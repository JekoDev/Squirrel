import {closeSync,constants,fstatSync,lstatSync,openSync,readSync} from 'node:fs';

// Check the opened file itself. Compare identities also on platforms without O_NOFOLLOW.
export function readPrivateFile(path, limit, message) {
  const expected = lstatSync(path,{bigint:true});
  if (!expected.isFile()) throw new Error(message);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd,{bigint:true});
    if (!info.isFile() || info.dev !== expected.dev || info.ino !== expected.ino ||
        info.size > BigInt(limit) || (process.platform !== 'win32' && (info.mode & 0o077n) !== 0n)) {
      throw new Error(message);
    }
    const data = Buffer.alloc(limit + 1);
    let used = 0;
    while (used <= limit) {
      const count = readSync(fd,data,used,data.length-used,null);
      if (!count) break;
      used += count;
    }
    if (BigInt(used) !== info.size) throw new Error(message);
    return data.toString('utf8',0,used);
  } finally {
    closeSync(fd);
  }
}
