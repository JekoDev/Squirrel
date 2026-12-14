import { createHmac } from 'node:crypto';

// Independent Base32 decoding and test token generator.
export function authenticatorCode(secret, offset = 0) {
  const bits = [...secret].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(group => parseInt(group,2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)+offset));
  const digest = createHmac('sha1',key).update(counter).digest();
  return String((digest.readUInt32BE(digest.at(-1)&15) & 0x7fffffff) % 1000000).padStart(6,'0');
}
