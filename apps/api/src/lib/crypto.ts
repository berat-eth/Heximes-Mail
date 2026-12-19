import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function parseCredKey(raw: string): Buffer {
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('CRED_KEY 32 baytlık anahtarın base64 hali olmalı (openssl rand -base64 32).');
  }
  return key;
}

/** AES-256-GCM: dönen biçim `iv.tag.veri` (hepsi base64url). */
export function encryptJson(key: Buffer, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptJson<T>(key: Buffer, payload: string): T | null {
  try {
    const [ivS, tagS, dataS] = payload.split('.');
    if (!ivS || !tagS || !dataS) return null;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivS, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagS, 'base64url'));
    const out = Buffer.concat([decipher.update(Buffer.from(dataS, 'base64url')), decipher.final()]);
    return JSON.parse(out.toString('utf8')) as T;
  } catch {
    return null;
  }
}
