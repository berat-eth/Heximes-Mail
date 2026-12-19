import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';
import { sniffRasterImage } from '../lib/preview';

/**
 * Uzak görselleri kullanıcı adına sunucudan indirir (SSRF korumalı).
 * - Yalnızca http/https, 80/443, kimlik bilgisiz URL'ler.
 * - DNS'teki TÜM adresler özel/loopback/link-local/metadata değilse izin verilir;
 *   bağlantı çözümlenen IP'ye sabitlenir (DNS rebinding engellenir).
 * - En fazla 3 yönlendirme; her adım yeniden doğrulanır.
 * - 5 sn zaman aşımı, 2 MB üst sınır, yalnızca raster görseller (SVG/HTML reddedilir).
 */

export const REMOTE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

export class MediaFetchError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'MediaFetchError';
  }
}

function ipv4Blocked(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function ipv6Blocked(ip: string): boolean {
  const lower = ip.toLowerCase().split('%')[0]!;
  if (lower === '::' || lower === '::1') return true;
  // IPv4 eşlemeli (::ffff:1.2.3.4) veya NAT64 (64:ff9b::/96)
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (v4) return ipv4Blocked(v4[1]!);
  const groups = expandIpv6(lower);
  if (!groups) return true;
  const [g0, g1] = groups;
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // dokümantasyon
  if (g0 === 0 && g1 === 0) return true; // ::/96 (eşlenmemiş düşük adresler)
  if (g0 === 0x0064 && g1 === 0xff9b) return true; // NAT64
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  const all = [...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => '0'), ...tail];
  if (all.length !== 8) return null;
  const out: number[] = [];
  for (const part of all) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    out.push(Number.parseInt(part, 16));
  }
  return out;
}

export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return ipv4Blocked(address);
  if (family === 6) return ipv6Blocked(address);
  return true;
}

interface ValidatedUrl {
  url: URL;
  address: string;
  family: 4 | 6;
  hostname: string;
}

function parseTarget(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new MediaFetchError('invalid-url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new MediaFetchError('protocol');
  if (url.username || url.password) throw new MediaFetchError('credentials');
  if (url.port && !((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443'))) {
    throw new MediaFetchError('port');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new MediaFetchError('host');
  }
  return url;
}

async function resolveSafe(raw: string): Promise<ValidatedUrl> {
  const url = parseTarget(raw);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: { address: string; family: number }[];
  if (net.isIP(hostname)) {
    addresses = [{ address: hostname, family: net.isIP(hostname) }];
  } else {
    try {
      addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new MediaFetchError('dns');
    }
  }
  if (addresses.length === 0) throw new MediaFetchError('dns');
  for (const a of addresses) {
    if (isBlockedAddress(a.address)) throw new MediaFetchError('blocked-address');
  }
  const chosen = addresses[0]!;
  const family = (net.isIPv4(chosen.address) ? 4 : 6) as 4 | 6;
  return { url, address: chosen.address, family, hostname };
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body?: Buffer;
}

interface FetchProfile {
  accept: string;
  userAgent: string;
  maxBytes: number;
  /** İçerik türü kabul edilebilir mi? */
  allowContentType: (contentType: string) => boolean;
}

const IMAGE_PROFILE: FetchProfile = {
  accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1',
  userAgent: 'HeximesMail-ImageProxy/1.0',
  maxBytes: REMOTE_IMAGE_MAX_BYTES,
  allowContentType: (ct) => ct.startsWith('image/') && !ct.includes('svg'),
};

function requestOnce(target: ValidatedUrl, redirectsLeft: number, profile: FetchProfile = IMAGE_PROFILE): Promise<RawResponse> {
  return new Promise<RawResponse>((resolve, reject) => {
    const isHttps = target.url.protocol === 'https:';
    const lookup: LookupFunction = ((_hostname: string, opts: { all?: boolean }, cb: (...args: unknown[]) => void) => {
      if (opts && opts.all) cb(null, [{ address: target.address, family: target.family }]);
      else cb(null, target.address, target.family);
    }) as unknown as LookupFunction;

    const req = (isHttps ? https : http).request(
      {
        protocol: target.url.protocol,
        hostname: target.hostname,
        port: isHttps ? 443 : 80,
        path: `${target.url.pathname}${target.url.search}`,
        method: 'GET',
        agent: false,
        lookup,
        servername: isHttps ? target.hostname : undefined,
        headers: {
          accept: profile.accept,
          'accept-encoding': 'identity',
          'user-agent': profile.userAgent,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const cleanup = () => {
          clearTimeout(timer);
          res.destroy();
        };
        if ([301, 302, 303, 307, 308].includes(status)) {
          const location = res.headers.location;
          res.resume();
          cleanup();
          if (!location) {
            reject(new MediaFetchError('redirect-no-location'));
            return;
          }
          if (redirectsLeft <= 0) {
            reject(new MediaFetchError('too-many-redirects'));
            return;
          }
          let nextUrl: string;
          try {
            nextUrl = new URL(location, target.url).toString();
          } catch {
            reject(new MediaFetchError('redirect-invalid'));
            return;
          }
          resolve(
            resolveSafe(nextUrl).then((next) => requestOnce(next, redirectsLeft - 1, profile)),
          );
          return;
        }
        if (status !== 200) {
          cleanup();
          reject(new MediaFetchError(`status-${status}`));
          return;
        }
        const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
        if (!profile.allowContentType(contentType)) {
          cleanup();
          reject(new MediaFetchError('content-type'));
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > profile.maxBytes) {
          cleanup();
          reject(new MediaFetchError('too-large'));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > profile.maxBytes) {
            cleanup();
            reject(new MediaFetchError('too-large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          clearTimeout(timer);
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks) });
        });
        res.on('error', () => {
          clearTimeout(timer);
          reject(new MediaFetchError('response-error'));
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error('timeout'));
    }, TIMEOUT_MS);
    timer.unref?.();
    req.on('error', () => {
      clearTimeout(timer);
      reject(new MediaFetchError('network'));
    });
    req.end();
  });
}

export interface RemoteImage {
  content: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
}

export async function fetchRemoteImage(rawUrl: string): Promise<RemoteImage> {
  const target = await resolveSafe(rawUrl);
  const res = await requestOnce(target, MAX_REDIRECTS);
  const body = res.body;
  if (!body || body.length === 0) throw new MediaFetchError('empty');
  // İçerik türü başlıktan değil baytlardan doğrulanır.
  const sniffed = sniffRasterImage(body);
  if (!sniffed) throw new MediaFetchError('not-raster-image');
  return { content: body, mimeType: sniffed };
}

const KEY_PROFILE: FetchProfile = {
  accept: 'application/pgp-keys, application/octet-stream;q=0.9, text/plain;q=0.5',
  userAgent: 'HeximesMail-KeyLookup/1.0',
  maxBytes: 512 * 1024,
  // HTML hata sayfaları anahtar olarak denenmez.
  allowContentType: (ct) => !ct.includes('html'),
};

/**
 * OpenPGP açık anahtarını (WKD / anahtar sunucusu) aynı SSRF korumasıyla indirir.
 * Yalnız https; 404 gibi durumlar MediaFetchError olarak döner.
 */
export async function fetchPublicKeyBytes(rawUrl: string): Promise<Buffer> {
  if (!/^https:\/\//i.test(rawUrl)) throw new MediaFetchError('protocol');
  const target = await resolveSafe(rawUrl);
  const res = await requestOnce(target, MAX_REDIRECTS, KEY_PROFILE);
  if (!res.body || res.body.length === 0) throw new MediaFetchError('empty');
  return res.body;
}
