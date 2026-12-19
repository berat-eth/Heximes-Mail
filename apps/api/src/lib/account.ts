import type { AccountCredentials } from '@heximes/shared';
import { sha256Hex } from './crypto';

/** Hesap kimliği: küçük harfli e-posta adresinin sha256 özetinin ilk 16 hex karakteri. */
export function accountIdFor(email: string): string {
  return sha256Hex(email.trim().toLowerCase()).slice(0, 16);
}

/**
 * Bağlantı anahtarı: e-posta + (şifre, sunucu, kullanıcı adı) özeti.
 * Aynı adresi farklı şifreyle tutan bir oturum, başkasının canlı bağlantısını kullanamaz.
 */
export function connectionKey(account: AccountCredentials): string {
  const s = account.server;
  const secret = [account.password, s?.imap.host ?? '', s?.imap.port ?? '', s?.imap.secure ?? '', s?.username ?? ''].join('\u0000');
  return `${account.email.trim().toLowerCase()}|${sha256Hex(secret).slice(0, 24)}`;
}
