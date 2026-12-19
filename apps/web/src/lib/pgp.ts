import { useSyncExternalStore } from 'react';
import type { PgpOwnKey } from '@heximes/shared';

/**
 * Uçtan uca şifreleme (OpenPGP, RFC 3156 PGP/MIME).
 * - Anahtar çifti tarayıcıda üretilir; özel anahtar parolayla kilitlenip öyle sunucuya gider.
 * - Kilidi açılmış özel anahtar yalnız bu sekmenin belleğinde durur; sayfa kapanınca/çıkışta silinir.
 * - Şifreleme ve çözme tamamen tarayıcıda yapılır; sunucu düz içeriği hiç görmez.
 */

type OpenPgp = typeof import('openpgp');
let lib: Promise<OpenPgp> | null = null;
function openpgp(): Promise<OpenPgp> {
  lib ??= import('openpgp');
  return lib;
}

// ---- kilit durumu (yalnız bellek) ----

let unlocked: { fingerprint: string; key: import('openpgp').PrivateKey } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function lockKey(): void {
  unlocked = null;
  emit();
}

export function isUnlocked(fingerprint?: string): boolean {
  return unlocked !== null && (!fingerprint || unlocked.fingerprint === fingerprint);
}

/** Bileşenlerin kilit durumunu izlemesi için. */
export function useKeyUnlocked(fingerprint?: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => isUnlocked(fingerprint),
  );
}

export class PgpError extends Error {}

// Oturum düşerse (401) kilitli anahtar bellekten silinir.
if (typeof window !== 'undefined') window.addEventListener('hp-unauthorized', () => lockKey());

export async function unlockKey(own: PgpOwnKey, passphrase: string): Promise<void> {
  const pgp = await openpgp();
  const priv = await pgp.readPrivateKey({ armoredKey: own.privateKey });
  try {
    const key = await pgp.decryptKey({ privateKey: priv, passphrase });
    unlocked = { fingerprint: own.fingerprint, key };
    emit();
  } catch {
    throw new PgpError('Şifreleme parolası yanlış.');
  }
}

export async function generateKeyPair(name: string, email: string, passphrase: string) {
  if (passphrase.length < 10) throw new PgpError('Şifreleme parolası en az 10 karakter olmalı.');
  const pgp = await openpgp();
  const { publicKey, privateKey } = await pgp.generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy', // Thunderbird, Proton, GnuPG ile en geniş uyum
    userIDs: [{ name: name.trim() || undefined, email }],
    passphrase,
    format: 'armored',
  });
  return { publicKey, privateKey };
}

/** Elle yüklenen anahtar çiftini (ör. başka programdan dışa aktarılan) parolayla doğrular. */
export async function prepareImportedKey(armoredPrivate: string, passphrase: string) {
  const pgp = await openpgp();
  let priv: import('openpgp').PrivateKey;
  try {
    priv = await pgp.readPrivateKey({ armoredKey: armoredPrivate });
  } catch {
    throw new PgpError('Özel anahtar okunamadı.');
  }
  if (priv.isDecrypted()) throw new PgpError('Bu anahtar parolasız. Lütfen parolayla korunan bir anahtar yükleyin.');
  try {
    await pgp.decryptKey({ privateKey: priv, passphrase });
  } catch {
    throw new PgpError('Anahtarın parolası yanlış.');
  }
  return { publicKey: priv.toPublic().armor(), privateKey: priv.armor() };
}

export function formatFingerprint(fp: string): string {
  return fp.replace(/(.{4})/g, '$1 ').trim();
}

// ---- MIME oluşturma (şifreli parçanın içi) ----

export interface PlainPart {
  filename: string;
  mimeType: string;
  content: Uint8Array;
}

function b64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/.{1,76}/g, '$&\r\n');
}

function boundary(): string {
  const r = crypto.getRandomValues(new Uint8Array(12));
  return `hm-${Array.from(r, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** RFC 2231 uyumlu dosya adı parametresi (Türkçe karakterler korunur). */
function filenameParam(name: string): string {
  const safe = name.replace(/[\r\n"\\]/g, '_');
  if (/^[\x20-\x7e]*$/.test(safe)) return `filename="${safe}"`;
  return `filename*=UTF-8''${encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
}

export function buildInnerMime(input: { subject: string; html: string; text: string; attachments: PlainPart[] }): string {
  const enc = new TextEncoder();
  const alt = boundary();
  const altPart =
    `Content-Type: multipart/alternative; boundary="${alt}"\r\n\r\n` +
    `--${alt}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(enc.encode(input.text))}` +
    `--${alt}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(enc.encode(input.html))}` +
    `--${alt}--\r\n`;
  // "Korumalı başlık" (protected headers): gerçek konu şifreli parçada da taşınır.
  const subject = `=?UTF-8?B?${btoa(String.fromCharCode(...enc.encode(input.subject)))}?=`;
  const mixed = boundary();
  let out = `Content-Type: multipart/mixed; boundary="${mixed}"; protected-headers="v1"\r\nSubject: ${subject}\r\n\r\n--${mixed}\r\n${altPart}`;
  for (const a of input.attachments) {
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(a.mimeType) ? a.mimeType : 'application/octet-stream';
    out +=
      `--${mixed}\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n` +
      `Content-Disposition: attachment; ${filenameParam(a.filename)}\r\n\r\n${b64(a.content)}`;
  }
  return `${out}--${mixed}--\r\n`;
}

// ---- şifreleme ----

/** Alıcıların ve gönderenin açık anahtarlarına şifreler; gönderen hesabın anahtarı açıksa onunla imzalar. */
export async function encryptMime(mime: string, recipientKeys: string[], signer: string): Promise<string> {
  const pgp = await openpgp();
  const encryptionKeys = await Promise.all(recipientKeys.map((armoredKey) => pgp.readKey({ armoredKey })));
  const message = await pgp.createMessage({ text: mime, format: 'binary' });
  return pgp.encrypt({
    message,
    encryptionKeys,
    signingKeys: unlocked?.fingerprint === signer ? unlocked.key : undefined,
    format: 'armored',
  });
}

// ---- çözme ----

export interface DecryptedMail {
  html: string | null;
  text: string;
  attachments: { filename: string; mimeType: string; content: Uint8Array }[];
  signature: 'gecerli' | 'gecersiz' | 'imzasiz' | 'dogrulanamadi';
}

export async function decryptMail(armoredOrBinary: string | Uint8Array, senderKey: string | null): Promise<DecryptedMail> {
  if (!unlocked) throw new PgpError('Önce şifreleme anahtarınızın kilidini açın.');
  const pgp = await openpgp();
  const message =
    typeof armoredOrBinary === 'string'
      ? await pgp.readMessage({ armoredMessage: armoredOrBinary })
      : await pgp.readMessage({ binaryMessage: armoredOrBinary });
  const verificationKeys = senderKey ? [await pgp.readKey({ armoredKey: senderKey })] : undefined;
  let result: Awaited<ReturnType<typeof pgp.decrypt<Uint8Array>>>;
  try {
    result = await pgp.decrypt({ message, decryptionKeys: unlocked.key, verificationKeys, format: 'binary' });
  } catch {
    throw new PgpError('Bu posta sizin anahtarınızla çözülemedi. Başka bir anahtar için şifrelenmiş olabilir.');
  }
  let signature: DecryptedMail['signature'] = 'imzasiz';
  if (result.signatures.length > 0) {
    if (!verificationKeys) signature = 'dogrulanamadi';
    else {
      try {
        await result.signatures[0]!.verified;
        signature = 'gecerli';
      } catch {
        signature = 'gecersiz';
      }
    }
  }
  const bytes = result.data;
  const text = new TextDecoder().decode(bytes);
  // PGP/MIME ise içinde bir MIME varlığı vardır; satır içi PGP ise doğrudan metindir.
  if (/^content-type:/im.test(text.slice(0, 2000))) {
    const { default: PostalMime } = await import('postal-mime');
    const parsed = await PostalMime.parse(bytes);
    return {
      html: parsed.html ?? null,
      text: parsed.text ?? '',
      attachments: parsed.attachments.map((a) => ({
        filename: a.filename ?? 'ek',
        mimeType: a.mimeType || 'application/octet-stream',
        content: typeof a.content === 'string' ? new TextEncoder().encode(a.content) : new Uint8Array(a.content),
      })),
      signature,
    };
  }
  return { html: null, text, attachments: [], signature };
}

// ---- şifreli posta tespiti ----

export const PGP_BLOCK_RE = /-----BEGIN PGP MESSAGE-----[\s\S]+?-----END PGP MESSAGE-----/;

export function findEncryptedPart(message: {
  attachments: { id: string; filename: string; mimeType: string }[];
  text?: string;
}): { kind: 'attachment'; id: string } | { kind: 'inline'; armored: string } | null {
  const hasPgpMime = message.attachments.some((a) => a.mimeType.toLowerCase() === 'application/pgp-encrypted');
  const part = message.attachments.find(
    (a) =>
      /\.(asc|pgp|gpg)$/i.test(a.filename) &&
      (hasPgpMime || a.filename.toLowerCase() === 'encrypted.asc' || a.filename.toLowerCase() === 'msg.asc'),
  );
  if (part) return { kind: 'attachment', id: part.id };
  const inline = message.text ? PGP_BLOCK_RE.exec(message.text) : null;
  if (inline) return { kind: 'inline', armored: inline[0] };
  return null;
}
