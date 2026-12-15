import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, copyFileSync, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, mkdtempSync, openSync,
  readSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import {readPrivateFile} from './read-private-file.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// v1: authenticated magic + 96-bit nonce, ciphertext, 128-bit GCM tag.
const magic = Buffer.from('SQBAK001');
const headerSize = magic.length + 12;
const tagSize = 16;
const limit = 32 * 1024 ** 3;

function keyPath() {
  const file = process.env.SQUIRREL_BACKUP_KEY_FILE;
  if (!file || !file.endsWith('.key')) throw new Error('Set SQUIRREL_BACKUP_KEY_FILE to a dedicated .key file.');
  return resolve(file);
}

function readKey() {
  const file = keyPath();
  const hex = readPrivateFile(file, 66, 'Expected a private backup key file (owner access only).');
  if (!/^[a-f0-9]{64}(?:\r?\n)?$/i.test(hex)) throw new Error('Invalid backup key file.');
  return Buffer.from(hex.trim(), 'hex');
}

export function checkBackupKey(otherKeys){
  const key=readKey();
  try{
    if(otherKeys.some(value=>key.equals(Buffer.from(value,'hex'))))
      throw new Error('Use a dedicated backup key.');
  }finally{key.fill(0);}
}

function readExactly(fd, size, offset) {
  const bytes = Buffer.alloc(size);
  for (let done = 0; done < size;) {
    const n = readSync(fd, bytes, done, size - done, offset + done);
    if (!n) throw new Error('Truncated backup.');
    done += n;
  }
  return bytes;
}

// Prefer atomic publication. On volumes without links, copy the verified file
// exclusively. Readers there must wait for successful command completion.
function prepare(destination) {
  const output = resolve(destination);
  if (existsSync(output)) throw Object.assign(new Error('Destination already exists.'),{code:'EEXIST'});
  mkdirSync(dirname(output), { recursive:true, mode:0o700 });
  const dir = mkdtempSync(join(dirname(output), '.squirrel-archive-'));
  // An interrupted process can leave plaintext here. Match the Git and Docker
  // exclusions and the preflight scanners even if the file is moved elsewhere.
  const staging = join(dir, 'staging.dump');
  const commit = () => {
    try { linkSync(staging, output); }
    catch (error) {
      if (!['EPERM','ENOTSUP','EOPNOTSUPP','ENOSYS','EXDEV'].includes(error.code)) throw error;
      copyFileSync(staging,output,constants.COPYFILE_EXCL);
    }
    return output;
  };
  return {staging, commit, cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}

export function publish(destination, generate) {
  const entry = prepare(destination);
  try {
    generate(entry.staging);
    return entry.commit();
  } finally { entry.cleanup(); }
}

function writeAll(target, bytes) {
  if (target === undefined) return;
  for (let offset=0; offset<bytes.length;) {
    const n = writeSync(target,bytes,offset,bytes.length-offset);
    if (!n) throw new Error('Incomplete archive write.');
    offset += n;
  }
}

// The producer must finish successfully before returning from its async iterator.
// Only ciphertext goes to disk, even while the dump is still running.
export async function sealStream(destination, produce, { distinctFrom } = {}) {
  if (!destination.endsWith('.sqbak')) throw new Error('Encrypted archives require the .sqbak extension.');
  const key = readKey();
  let entry;
  try {
    if (distinctFrom && key.equals(distinctFrom)) throw new Error('Use separate authenticator and backup keys.');
    entry = prepare(destination);
    const digest = createHash('sha256');
    const header = Buffer.concat([magic,randomBytes(12)]);
    const cipher = createCipheriv('aes-256-gcm',key,header.subarray(magic.length),{authTagLength:tagSize});
    cipher.setAAD(header);
    const fd = openSync(entry.staging,'wx',0o600);
    let size = 0;
    try {
      writeAll(fd,header);
      for await (const chunk of produce()) {
        size += chunk.length;
        if (size > limit) throw new Error('Maximum payload is 32 GiB.');
        digest.update(chunk);
        writeAll(fd,cipher.update(chunk));
      }
      if (!size) throw new Error('Empty backup stream.');
      writeAll(fd,cipher.final());
      writeAll(fd,cipher.getAuthTag());
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (!digest.digest().equals(transform(entry.staging,null,key,false))) throw new Error('Backup readback failed.');
    return entry.commit();
  } finally {
    key.fill(0);
    entry?.cleanup();
  }
}

// Recovery probes may read a bounded payload in RAM. Never expose unauthenticated chunks.
export function readProbeArchive(input, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 ** 2) throw new Error('Invalid probe limit.');
  const key = readKey();
  const chunks = [];
  try {
    transform(input,null,key,false,{chunks,maxBytes});
    return Buffer.concat(chunks);
  } finally {
    for (const chunk of chunks) chunk.fill(0);
    key.fill(0);
  }
}

function transform(input, output, key, encrypt, probe) {
  const source = openSync(input, 'r');
  let target;
  try {
    const info = fstatSync(source);
    const size = info.size - (encrypt ? 0 : headerSize + tagSize);
    if (probe && size > probe.maxBytes) throw new Error('Archive too large for in-memory probe.');
    if (!info.isFile() || size < 1 || size > limit) throw new Error('Invalid backup size. Maximum payload is 32 GiB.');
    const header = encrypt ? Buffer.concat([magic,randomBytes(12)]) : readExactly(source,headerSize,0);
    if (!header.subarray(0,magic.length).equals(magic)) throw new Error('Unrecognized backup format.');
    const cipher = (encrypt ? createCipheriv : createDecipheriv)('aes-256-gcm',key,header.subarray(magic.length),{authTagLength:tagSize});
    cipher.setAAD(header);
    if (!encrypt) cipher.setAuthTag(readExactly(source,tagSize,headerSize+size));
    if (output) target = openSync(output,'wx',0o600);
    const write = bytes => probe ? probe.chunks.push(bytes) : writeAll(target,bytes);
    if (encrypt) write(header);
    const digest = createHash('sha256');
    for (let offset=0; offset<size;) {
      const bytes = readExactly(source,Math.min(1024*1024,size-offset),offset+(encrypt ? 0 : headerSize));
      const converted = cipher.update(bytes);
      digest.update(encrypt ? bytes : converted);
      write(converted);
      offset += bytes.length;
    }
    let tail;
    try { tail = cipher.final(); }
    catch { throw new Error('Backup authentication failed. Check the key and archive.'); }
    if (!encrypt) digest.update(tail);
    write(tail);
    if (encrypt) write(cipher.getAuthTag());
    if (target !== undefined) fsyncSync(target);
    const end = fstatSync(source);
    if (end.size !== info.size || end.mtimeMs !== info.mtimeMs) throw new Error('Input changed during processing.');
    return digest.digest();
  } finally {
    closeSync(source);
    if (target !== undefined) closeSync(target);
  }
}

export function archive(command, input, destination) {
  if (command === 'keygen' && !input && !destination) {
    return publish(keyPath(), file => writeFileSync(file,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600,flush:true}));
  }
  if (!input || !['seal','open','verify'].includes(command) || (command === 'verify' ? destination : !destination)) {
    throw new Error('Usage: db:archive keygen | seal <snapshot> <file.sqbak> | verify <file.sqbak> | open <file.sqbak> <snapshot>');
  }
  const seal = command === 'seal';
  if (!(seal ? destination : input).endsWith('.sqbak')) throw new Error('Encrypted archives require the .sqbak extension.');
  const key = readKey();
  try {
    if (command === 'verify') {
      transform(input,null,key,false);
      return;
    }
    return publish(destination, file => {
      const digest = transform(input,file,key,seal);
      if (seal && !digest.equals(transform(file,null,key,false))) throw new Error('Backup readback failed.');
    });
  } finally {
    key.fill(0);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2).filter(arg => arg !== '--');
    if (args.length > 3) throw new Error('Unexpected archive arguments.');
    archive(...args);
    console.info('Backup archive operation completed.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
