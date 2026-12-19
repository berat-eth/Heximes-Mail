import { createHash } from 'node:crypto';
import * as openpgp from 'openpgp';
import type { PgpKeySource } from '@heximes/shared';
import { fetchPublicKeyBytes } from '../media/proxy';

/**
 * Sunucu tarafında OpenPGP anahtarları yalnız DOĞRULANIR; hiçbir anahtarla şifre çözülmez.
 * Özel anahtar sunucuya yalnız parolayla kilitli halde gelir ve öyle saklanır.
 */

export const MAX_ARMORED_KEY = 200_000;

export interface ParsedPublicKey {
  armored: string;
  fingerprint: string;
  emails: string[];
}

export class KeyError extends Error {}

function emailsOf(key: openpgp.Key): string[] {
  const out = new Set<string>();
  for (const id of key.getUserIDs()) {
    const m = /<([^<>\s]+@[^<>\s]+)>/.exec(id) ?? /^([^<>\s]+@[^<>\s]+)$/.exec(id.trim());
    if (m?.[1]) out.add(m[1].toLowerCase());
  }
  return [...out];
}

async function usableForEncryption(key: openpgp.Key): Promise<boolean> {
  try {
    if (await key.isRevoked()) return false;
    await key.getEncryptionKey();
    return true;
  } catch {
    return false;
  }
}

/** Zırhlı veya ikili açık anahtarı okur; şifrelemeye uygun değilse hata verir. */
export async function parsePublicKey(input: string | Uint8Array): Promise<ParsedPublicKey> {
  let key: openpgp.Key;
  try {
    key =
      typeof input === 'string'
        ? await openpgp.readKey({ armoredKey: input })
        : await openpgp.readKey({ binaryKey: input });
  } catch {
    throw new KeyError('Açık anahtar okunamadı. Anahtarın tamamını ("-----BEGIN PGP PUBLIC KEY BLOCK-----" dahil) yapıştırın.');
  }
  if (key.isPrivate()) throw new KeyError('Bu bir özel anahtar. Buraya yalnız açık anahtar eklenebilir.');
  if (!(await usableForEncryption(key))) {
    throw new KeyError('Bu anahtar şifreleme için kullanılamıyor (süresi dolmuş, iptal edilmiş veya şifreleme alt anahtarı yok).');
  }
  return { armored: key.armor(), fingerprint: key.getFingerprint().toUpperCase(), emails: emailsOf(key) };
}

/** Kullanıcının kendi anahtar çiftini doğrular: özel anahtar kilitli olmalı ve açık anahtarla eşleşmeli. */
export async function validateOwnKeyPair(publicArmored: string, privateArmored: string, email: string) {
  const pub = await parsePublicKey(publicArmored);
  let priv: openpgp.PrivateKey;
  try {
    priv = await openpgp.readPrivateKey({ armoredKey: privateArmored });
  } catch {
    throw new KeyError('Özel anahtar okunamadı.');
  }
  // Uçtan uca şifrelemenin temeli: sunucu kilitsiz özel anahtarı asla kabul etmez.
  if (priv.isDecrypted()) {
    throw new KeyError('Özel anahtar parolayla korunmuyor. Sunucuya yalnız parolayla kilitlenmiş anahtar kaydedilebilir.');
  }
  if (priv.getFingerprint().toUpperCase() !== pub.fingerprint) {
    throw new KeyError('Açık ve özel anahtar birbiriyle eşleşmiyor.');
  }
  if (!pub.emails.includes(email.toLowerCase())) {
    throw new KeyError(`Anahtar ${email} adresine ait değil. Anahtarın kullanıcı kimliğinde bu adres olmalı.`);
  }
  return { publicKey: pub.armored, privateKey: priv.armor(), fingerprint: pub.fingerprint };
}

// ---- WKD (Web Key Directory) ----

const ZB32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';

export function zbase32(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ZB32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += ZB32[(buffer << (5 - bits)) & 31];
  return out;
}

export function wkdUrls(email: string): string[] {
  const [local, domain] = email.toLowerCase().split('@') as [string, string];
  const hash = zbase32(createHash('sha1').update(local, 'utf8').digest());
  const l = encodeURIComponent(local);
  return [
    `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${l}`,
    `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${l}`,
  ];
}

const cache = new Map<string, { at: number; result: { key: ParsedPublicKey; source: PgpKeySource } | null }>();
const CACHE_HIT_MS = 60 * 60 * 1000;
const CACHE_MISS_MS = 10 * 60 * 1000;

/** Alıcının açık anahtarını WKD'den, yoksa keys.openpgp.org'dan arar. Anahtar o adrese ait olmalı. */
export async function discoverPublicKey(email: string): Promise<{ key: ParsedPublicKey; source: PgpKeySource } | null> {
  const normalized = email.trim().toLowerCase();
  const hit = cache.get(normalized);
  if (hit && Date.now() - hit.at < (hit.result ? CACHE_HIT_MS : CACHE_MISS_MS)) return hit.result;

  const attempts: { url: string; source: PgpKeySource; armored: boolean }[] = [
    ...wkdUrls(normalized).map((url) => ({ url, source: 'wkd' as const, armored: false })),
    {
      url: `https://keys.openpgp.org/vks/v1/by-email/${encodeURIComponent(normalized)}`,
      source: 'keys.openpgp.org' as const,
      armored: true,
    },
  ];
  let result: { key: ParsedPublicKey; source: PgpKeySource } | null = null;
  for (const a of attempts) {
    try {
      const bytes = await fetchPublicKeyBytes(a.url);
      const text = bytes.toString('utf8');
      const parsed = text.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')
        ? await parsePublicKey(text)
        : await parsePublicKey(new Uint8Array(bytes));
      if (!parsed.emails.includes(normalized)) continue;
      result = { key: parsed, source: a.source };
      break;
    } catch {
      // bu kaynakta yok; sıradakine geç
    }
  }
  cache.set(normalized, { at: Date.now(), result });
  if (cache.size > 2000) cache.delete(cache.keys().next().value as string);
  return result;
}
