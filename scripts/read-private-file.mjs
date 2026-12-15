import {closeSync,constants,fstatSync,lstatSync,openSync,readSync} from 'node:fs';

// Check the opened file itself. Compare identities also on platforms without O_NOFOLLOW.
export function readPrivateFile(path, limit, message) {
  return readCheckedFile(path, limit, message, true).toString('utf8');
}

export function readProjectFile(path, limit, message) {
  return readCheckedFile(path, limit, message, false);
}

function readCheckedFile(path, limit, message, privateOnly) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0));
  } catch (error) {
    if (error.code === 'ENOENT') throw error;
    throw new Error(message);
  }
  try {
    const info = fstatSync(fd,{bigint:true});
    const expected = lstatSync(path,{bigint:true});
    if (!info.isFile() || !expected.isFile() || info.dev !== expected.dev || info.ino !== expected.ino ||
        (privateOnly && (info.nlink !== 1n || (process.platform !== 'win32' && (info.mode & 0o077n) !== 0n)))) {
      throw new Error(message);
    }
    if (info.size > BigInt(limit)) {
      if (!privateOnly) return null;
      throw new Error(message);
    }
    const data = Buffer.alloc(Number(info.size) + 1);
    let used = 0;
    while (used < data.length) {
      const count = readSync(fd,data,used,data.length-used,null);
      if (!count) break;
      used += count;
    }
    const after = fstatSync(fd,{bigint:true});
    if (BigInt(used) !== info.size || info.ctimeNs !== after.ctimeNs || info.mtimeNs !== after.mtimeNs ||
        info.size !== after.size || info.nlink !== after.nlink) throw new Error(message);
    return data.subarray(0,used);
  } finally {
    closeSync(fd);
  }
}
