import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DomainError } from '@squirrel/domain';

export function totpKey(value: string | undefined) {
  if (!value) return null;
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error('SQUIRREL_TOTP_KEY must contain 32 random bytes in hex.');
  return Buffer.from(value, 'hex');
}

export function base32(bytes: Buffer) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, acc = 0, output = '';
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += alphabet[(acc >>> bits) & 31];
    }
  }
  if (bits) output += alphabet[(acc << (5 - bits)) & 31];
  return output;
}

export function totpCode(secret: Buffer, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = digest[19]! & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export function matchTotp(secret: Buffer, code: string, last: number, now = Date.now()) {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const step = Math.floor(now / 30000);
  for (const candidate of [step + 1, step, step - 1]) {
    if (candidate > last && timingSafeEqual(Buffer.from(totpCode(secret, candidate)), Buffer.from(code))) return candidate;
  }
  return null;
}

type Subject = { tenantId: string; id: string };
function aad(subject: Subject, sessionId?: string) {
  return Buffer.from(JSON.stringify(['squirrel-totp-v1', subject.tenantId, subject.id, sessionId ?? null]));
}

export function sealTotp(key: Buffer, secret: Buffer, subject: Subject, sessionId?: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(subject, sessionId));
  const data = Buffer.alloc(28);
  data.writeBigUInt64BE(BigInt(sessionId ? Date.now() + 300000 : 0));
  secret.copy(data, 8);
  return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

export function openTotp(key: Buffer | null, encoded: string, subject: Subject, sessionId?: string) {
  if (!key) throw new DomainError('TOTP_UNAVAILABLE', 'Authenticator key unavailable.', 503);
  try {
    const data = Buffer.from(encoded, 'base64url');
    if (data.length !== 56) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0,12));
    decipher.setAAD(aad(subject, sessionId));
    decipher.setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([decipher.update(data.subarray(12,-16)), decipher.final()]);
    if (sessionId && Number(plain.readBigUInt64BE()) <= Date.now()) throw new Error();
    return plain.subarray(8);
  } catch {
    if (sessionId) throw new DomainError('TOTP_SETUP_EXPIRED', 'Restart authenticator setup.', 400);
    throw new DomainError('TOTP_UNAVAILABLE', 'Authenticator key unavailable.', 503);
  }
}
