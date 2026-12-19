import dns from 'node:dns/promises';
import net from 'node:net';
import type { MailServerSettings, ServerEndpoint } from '@heximes/shared';
import { isBlockedAddress } from '../media/proxy';
import { MailError } from './errors';

/**
 * Kullanıcının giriş ekranında girdiği IMAP/SMTP sunucuları için koruma.
 *
 * Sunucu, kullanıcı adına bu adreslere bağlandığından denetimsiz bırakılırsa
 * iç ağa erişim (SSRF) ve port taraması için kullanılabilir. Bu yüzden:
 *  - yalnız geçerli alan adları kabul edilir (IP, "localhost", tek etiketli adlar değil),
 *  - yalnız bilinen posta portlarına izin verilir,
 *  - alan adı her bağlantıdan hemen önce çözülür; özel/yerel/ayrılmış bir IP'ye çıkarsa reddedilir,
 *  - bağlantı çözülen IP'ye sabitlenir (DNS rebinding'e karşı); TLS doğrulaması alan adıyla yapılır,
 *  - STARTTLS kullanan bağlantılarda şifreleme zorunludur (şifre düz metin gitmez).
 */

export const IMAP_PORTS = [993, 143] as const;
export const SMTP_PORTS = [465, 587, 25, 2525] as const;

const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export interface ConnectTarget {
  /** Bağlanılacak adres (özel sunucuda çözülmüş IP). */
  host: string;
  /** TLS SNI ve sertifika doğrulaması için alan adı. */
  servername?: string;
  port: number;
  secure: boolean;
  /** true: STARTTLS zorunlu. */
  requireTLS: boolean;
}

/** İzin listesi boşsa her genel sunucu; doluysa yalnız listedeki alan adı veya alt alan adları. */
export function hostAllowed(host: string, allowlist: string[] | undefined): boolean {
  if (!allowlist || allowlist.length === 0) return true;
  const h = host.toLowerCase().replace(/\.$/, '');
  return allowlist.some((d) => h === d || h.endsWith(`.${d}`));
}

export function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.$/, '');
}

/** Biçim denetimi; hata varsa kullanıcıya gösterilecek Türkçe mesajı döndürür. */
export function endpointProblem(ep: ServerEndpoint, kind: 'imap' | 'smtp'): string | null {
  const label = kind === 'imap' ? 'Gelen posta (IMAP)' : 'Giden posta (SMTP)';
  const host = normalizeHost(ep.host);
  if (!host) return `${label} sunucu adresini girin.`;
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) return `${label} sunucusu için IP değil, alan adı girin (ör. mail.alanadi.com).`;
  if (!HOSTNAME_RE.test(host)) return `${label} sunucu adresi geçersiz.`;
  const allowed: readonly number[] = kind === 'imap' ? IMAP_PORTS : SMTP_PORTS;
  if (!allowed.includes(ep.port)) return `${label} portu ${allowed.join(', ')} değerlerinden biri olmalı.`;
  return null;
}

export function settingsProblem(s: MailServerSettings): string | null {
  return endpointProblem(s.imap, 'imap') ?? endpointProblem(s.smtp, 'smtp');
}

/** Kullanıcı tanımlı uç noktayı çözer, iç ağ adreslerini reddeder ve bağlantı hedefini döndürür. */
export async function resolveCustomEndpoint(ep: ServerEndpoint, kind: 'imap' | 'smtp'): Promise<ConnectTarget> {
  const problem = endpointProblem(ep, kind);
  if (problem) throw new MailError('BAD_SERVER', problem, 400);
  const hostname = normalizeHost(ep.host);
  let addresses: { address: string }[];
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new MailError('NO_CONNECTION', `${hostname} adresi bulunamadı. Sunucu adını kontrol edin.`, 502);
  }
  if (addresses.length === 0) {
    throw new MailError('NO_CONNECTION', `${hostname} adresi bulunamadı. Sunucu adını kontrol edin.`, 502);
  }
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    throw new MailError('BAD_SERVER', 'Bu sunucu adresine güvenlik nedeniyle bağlanılamaz.', 400);
  }
  return {
    host: addresses[0]!.address,
    servername: hostname,
    port: ep.port,
    secure: ep.secure,
    requireTLS: !ep.secure,
  };
}

/** .env'deki yönetici tanımlı sunucular güvenilirdir; olduğu gibi kullanılır (TLS yine zorunlu). */
export function trustedTarget(ep: ServerEndpoint): ConnectTarget {
  return { host: ep.host, port: ep.port, secure: ep.secure, requireTLS: !ep.secure };
}
