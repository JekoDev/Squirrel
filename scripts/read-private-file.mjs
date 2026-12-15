import {closeSync,constants,fstatSync,lstatSync,openSync,readSync} from 'node:fs';

// Check the opened file itself. Compare identities also on platforms without O_NOFOLLOW.
export function readPrivateFile(path, limit, message) {
  return readCheckedFile(path, limit, message, true).toString('utf8');
}

export function readProjectFile(path, limit, message) {
  return readCheckedFile(path, limit, message, false);
}

function readCheckedFile(path, limit, message, privateOnly) {
  const expected = lstatSync(path,{bigint:true});
  if (!expected.isFile()) throw new Error(message);
  if (!privateOnly && expected.size > BigInt(limit)) return null;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd,{bigint:true});
    if (!info.isFile() || info.dev !== expected.dev || info.ino !== expected.ino ||
        info.size > BigInt(limit) || (privateOnly && process.platform !== 'win32' && (info.mode & 0o077n) !== 0n)) {
      throw new Error(message);
    }
    const data = Buffer.alloc(Number(info.size) + 1);
    let used = 0;
    while (used < data.length) {
      const count = readSync(fd,data,used,data.length-used,null);
      if (!count) break;
      used += count;
    }
    if (BigInt(used) !== info.size) throw new Error(message);
    return data.subarray(0,used);
  } finally {
    closeSync(fd);
  }
}
