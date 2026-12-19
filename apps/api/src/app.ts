import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z, ZodError } from 'zod';
import {
  LIMITS,
  hasHeaderBreak,
  isValidEmail,
  normalizeEmail,
  normalizeSettings,
  sanitizeFilename,
  validateAddress,
  validateNewPassword,
  validateOutbound,
  type Address,
  type AttachmentMeta,
  type PgpKeySource,
  type AccountCredentials,
  type CommerceProvider,
  type MailServerSettings,
  type MetaInfo,
  type ComposeMode,
  type DraftInput,
  type MailEvent,
  type MailProvider,
  type SearchQuery,
  type SendInput,
  type SessionInfo,
  type SessionListItem,
  type SessionRecord,
  type UserSettings,
  type WatchHandle,
} from '@heximes/shared';
import { loadConfig, type AppConfig } from './config';
import { randomToken, safeEqual, sha256Hex } from './lib/crypto';
import { KeyError, MAX_ARMORED_KEY, discoverPublicKey, parsePublicKey, validateOwnKeyPair } from './lib/pgp-keys';
import { hostAllowed, normalizeHost, settingsProblem } from './lib/server-guard';
import { AppError, MailError, errors } from './lib/errors';
import { PREVIEW_MIME, sniffPreview } from './lib/preview';
import { createMailProvider } from './mail/factory';
import { Outbox } from './mail/outbox';
import { fetchRemoteImage } from './media/proxy';
import { createStores, type Stores } from './stores';

export const SESSION_COOKIE = '__Host-hp_session';
const CSRF_HEADER_VALUE = 'heximes-posta';
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ACCOUNT_LIMIT = 8;
const MAX_PENDING_SENDS = 10;
const MAX_PENDING_ENCRYPTED = 3;
const LOGIN_ACCOUNT_GLOBAL_LIMIT = 40;
const PGP_LOOKUP_MAX_PER_REQUEST = 20;
const PGP_LOOKUP_LIMIT = 120;
const PGP_LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const PGP_LOOKUP_CONCURRENCY = 4;
const LOGIN_IP_LIMIT = 25;
const MEDIA_TTL_MS = 10 * 60 * 1000;
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const COOKIE_OPTS = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/' };

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

declare module 'fastify' {
  interface FastifyRequest {
    auth: { session: SessionRecord } | null;
  }
}

type Subscriber = (event: MailEvent) => void;

class EventHub {
  private readonly subs = new Map<string, Set<Subscriber>>();

  subscribe(email: string, fn: Subscriber): () => void {
    let set = this.subs.get(email);
    if (!set) {
      set = new Set();
      this.subs.set(email, set);
    }
    set.add(fn);
    return () => {
      const current = this.subs.get(email);
      if (!current) return;
      current.delete(fn);
      if (current.size === 0) this.subs.delete(email);
    };
  }

  count(email: string): number {
    return this.subs.get(email)?.size ?? 0;
  }

  broadcast(email: string, event: MailEvent): void {
    const set = this.subs.get(email);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(event);
      } catch {
        // bir istemci hatası diğerlerini etkilemez
      }
    }
  }
}

export interface BuildAppOptions {
  config?: AppConfig;
  provider?: MailProvider;
  commerce?: CommerceProvider;
  stores?: Stores;
  logger?: FastifyServerOptions['logger'];
}

const addressSchema = z.object({
  name: z.string().max(200).optional(),
  email: z.string().min(3).max(254),
});

const draftSchema = z.object({
  draftId: z.string().max(400).optional(),
  to: z.array(addressSchema).max(60).optional(),
  cc: z.array(addressSchema).max(60).optional(),
  bcc: z.array(addressSchema).max(60).optional(),
  subject: z.string().max(4000).optional(),
  html: z.string().max(LIMITS.maxHtmlLength).optional(),
  text: z.string().max(LIMITS.maxHtmlLength).optional(),
  attachmentIds: z.array(z.string().min(1).max(200)).max(60).optional(),
  inReplyTo: z.string().max(900).optional(),
  references: z.array(z.string().max(900)).max(60).optional(),
});

const PGP_MESSAGE_RE = /^-----BEGIN PGP MESSAGE-----\r?\n[\s\S]+\r?\n-----END PGP MESSAGE-----\s*$/;

const sendSchema = draftSchema.extend({
  mode: z.enum(['new', 'reply', 'replyAll', 'forward']),
  encrypted: z.string().max(LIMITS.maxEncryptedLength).regex(PGP_MESSAGE_RE).optional(),
});

const endpointSchema = z.object({
  host: z.string().min(1).max(253),
  port: z.coerce.number().int().min(1).max(65535),
  secure: z.boolean(),
});

const loginSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(1).max(300),
  server: z
    .object({
      imap: endpointSchema,
      smtp: endpointSchema,
      username: z.string().max(254).optional(),
    })
    .optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(300),
  newPassword: z.string().min(1).max(300),
  confirmPassword: z.string().max(300).optional(),
});

const flagsSchema = z.object({
  ids: z.array(z.string().min(1).max(400)).min(1).max(500),
  seen: z.boolean().optional(),
  starred: z.boolean().optional(),
});

const idsSchema = z.object({ ids: z.array(z.string().min(1).max(400)).min(1).max(500) });
const moveSchema = idsSchema.extend({ folderId: z.string().min(1).max(400) });

function bodyAddresses(list: { name?: string; email: string }[] | undefined, label: string): Address[] {
  const out: Address[] = [];
  for (const a of list ?? []) {
    const email = normalizeEmail(a.email);
    const name = (a.name ?? '').trim();
    const err = validateAddress({ name, email }, label);
    if (err) throw errors.badRequest(err);
    out.push({ name, email });
  }
  return out;
}

function normalizeDraftInput(raw: z.infer<typeof draftSchema>): DraftInput {
  const subject = raw.subject ?? '';
  if (hasHeaderBreak(subject)) throw errors.badRequest('Konu satır sonu içeremez.');
  const to = bodyAddresses(raw.to, 'Alıcı');
  const cc = bodyAddresses(raw.cc, 'Bilgi alıcısı');
  const bcc = bodyAddresses(raw.bcc, 'Gizli alıcı');
  const html = raw.html ?? '';
  const text = raw.text ?? '';
  return {
    draftId: raw.draftId || undefined,
    to,
    cc,
    bcc,
    subject,
    html,
    text,
    attachmentIds: raw.attachmentIds ?? [],
    inReplyTo: raw.inReplyTo || undefined,
    references: raw.references,
  };
}

function parseDateParam(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw errors.badRequest(`Geçersiz tarih: ${name}. Biçim YYYY-AA-GG olmalı.`);
  }
  return value;
}

function parseBoolParam(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

function parseLimit(value: string | undefined, fallback: number, max = 100): number {
  const n = value ? Number.parseInt(value, 10) : NaN;
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

function encodeRFC5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function asciiFallback(filename: string): string {
  return filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
}

function extractRemoteImageUrls(html: string): string[] {
  const urls: string[] = [];
  const tagRe = /<img\b[^>]*>/gi;
  const srcRe = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const src = srcRe.exec(match[0]);
    if (!src) continue;
    let raw = (src[1] ?? src[2] ?? src[3] ?? '').trim();
    if (!raw) continue;
    raw = raw.replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(raw)) continue;
    if (!urls.includes(raw)) urls.push(raw);
    if (urls.length >= 20) break;
  }
  return urls;
}

function describeDevice(userAgent: string): string {
  const ua = userAgent || '';
  let browser = 'Tarayıcı';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';
  let os = '';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';
  if (!browser && !os) return 'Bilinmeyen cihaz';
  return os ? `${browser} · ${os}` : browser;
}

function deviceFromUa(userAgent: string): string {
  if (!userAgent) return 'Bilinmeyen cihaz';
  return describeDevice(userAgent);
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = opts.config ?? loadConfig();
  const stores = opts.stores ?? (await createStores(config));
  const provider = opts.provider ?? createMailProvider(config);
  // Gerçek ERP / e-ticaret bağlantısı eklenene kadar müşteri paneli boş döner.
  const commerce: CommerceProvider = opts.commerce ?? { getCustomer: async () => null };
  const hub = new EventHub();
  const outbox = new Outbox(provider, (email, result) => {
    hub.broadcast(email, { type: 'sent', sendId: result.sendId, ok: result.ok, error: result.error });
  });
  const watches = new Map<string, WatchHandle>();
  const watchTasks = new Map<string, Promise<void>>();

  if (config.serveWeb && !existsSync(path.join(config.webDist, 'index.html'))) {
    throw new Error('Web derlemesi bulunamadı (apps/web/dist). Önce "npm run build" çalıştırın.');
  }

  const app = Fastify({
    logger: opts.logger ?? false,
    disableRequestLogging: true,
    trustProxy: config.trustProxy,
    bodyLimit: LIMITS.maxHtmlLength + 1024 * 1024,
    // Konuşma ve ileti kimlikleri konu, adres ve klasör yolu taşır; varsayılan 100 karakterde 404 dönerdi.
    routerOptions: { maxParamLength: 4000 },
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: LIMITS.maxTotalAttachmentBytes, files: 1, fields: 4 },
  });
  if (config.serveWeb) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/',
      cacheControl: false,
      index: ['index.html'],
      setHeaders(reply, filePath) {
        // Varlıklar (hash'li dosya adları) uzun süre önbelleklenir; index.html onSend'de no-cache alır.
        reply.header(
          'Cache-Control',
          filePath.includes(`${path.sep}assets${path.sep}`)
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        );
      },
    });
  }

  app.decorateRequest('auth', null);

  // ---- güvenlik başlıkları ----
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    // Üretimde tarayıcı siteye yalnız HTTPS ile bağlansın (oturum çerezi de Secure).
    if (config.nodeEnv === 'production') reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    const ct = String(reply.getHeader('content-type') ?? '');
    if (ct.includes('text/html')) {
      if (!reply.getHeader('content-security-policy')) reply.header('Content-Security-Policy', APP_CSP);
      if (!reply.getHeader('cache-control')) reply.header('Cache-Control', 'no-cache');
    }
    if (request.url.startsWith('/api/') && !reply.getHeader('cache-control')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  // ---- oturum yükleme + CSRF ----
  app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/')) return;
    const token = request.cookies?.[SESSION_COOKIE];
    if (token) {
      const id = sha256Hex(token);
      const rec = await stores.sessions.get(id);
      if (rec) {
        const now = Date.now();
        if (now - rec.lastSeen > 30_000) {
          await stores.sessions.touch(id, now, config.sessionTtlMs);
          await stores.credentials.touch(rec.email, config.sessionTtlMs);
          rec.lastSeen = now;
        }
        request.auth = { session: rec };
      }
    }

    const method = request.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

    // 1) Özel başlık: basit siteler arası formlarla gönderilemez.
    const requestedWith = request.headers['x-requested-with'];
    if (typeof requestedWith !== 'string' || requestedWith !== CSRF_HEADER_VALUE) {
      throw errors.csrf();
    }
    // 2) Origin / Sec-Fetch-Site aynı kaynağı göstermeli.
    const origin = request.headers.origin;
    if (typeof origin === 'string' && origin !== 'null') {
      const host = request.headers.host ?? '';
      const expected = `${request.protocol}://${host}`;
      if (origin !== expected) throw errors.csrf();
    } else if (origin === 'null') {
      throw errors.csrf();
    }
    const site = request.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
      throw errors.csrf();
    }
    // 3) Oturum açıkken değiştiren isteklerde oturuma özgü CSRF belirteci zorunlu.
    if (request.auth && request.url.split('?')[0] !== '/api/auth/login') {
      const csrf = request.headers['x-csrf-token'];
      if (typeof csrf !== 'string' || !safeEqual(csrf, request.auth.session.csrfToken)) {
        throw errors.csrf();
      }
    }
  });

  // ---- hata işleyici: iç ayrıntılar istemciye sızmaz ----
  app.setErrorHandler((err, request, reply) => {
    if (err instanceof AppError) {
      const retry = (err as AppError & { retryAfterSeconds?: number }).retryAfterSeconds;
      if (retry && retry > 0) reply.header('Retry-After', String(retry));
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof MailError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION',
          message: 'Gönderilen bilgiler geçersiz. Lütfen alanları kontrol edip tekrar deneyin.',
        },
      });
    }
    const code = String((err as { code?: string }).code ?? '');
    const status = Number((err as { statusCode?: number }).statusCode ?? 0);
    if (code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT' || status === 413) {
      return reply.code(413).send({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Dosya çok büyük. En fazla 25 MB yükleyebilirsiniz.' },
      });
    }
    if (code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
      return reply.code(400).send({
        error: { code: 'BAD_REQUEST', message: 'Dosya yükleme isteği geçersiz.' },
      });
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send({
        error: { code: 'BAD_REQUEST', message: 'İstek işlenemedi. Lütfen tekrar deneyin.' },
      });
    }
    // Günlüğe içerik, konu, adres veya parola yazılmaz; yalnızca olay kodu.
    request.log.error({ event: 'unhandled_error', code: code || 'unknown' }, 'Beklenmeyen sunucu hatası');
    return reply.code(500).send({
      error: { code: 'INTERNAL', message: 'Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.' },
    });
  });

  // ---- yetki yardımcıları ----
  const requireAuth = async (request: FastifyRequest): Promise<void> => {
    if (!request.auth) throw errors.unauthorized();
  };
  const requireActiveSession = async (request: FastifyRequest): Promise<void> => {
    if (!request.auth) throw errors.unauthorized();
    if (request.auth.session.mustChangePassword) {
      throw new AppError(
        403,
        'PASSWORD_CHANGE_REQUIRED',
        'Devam etmek için önce şifrenizi değiştirmeniz gerekiyor.',
      );
    }
  };
  const activePre = [requireAuth, requireActiveSession];

  const sessionInfo = (session: SessionRecord): SessionInfo => ({
    user: { email: session.email, mustChangePassword: session.mustChangePassword },
    csrfToken: session.csrfToken,
    provider: provider.kind,
    ...(session.server ? { server: session.server } : {}),
  });

  const displayNameFor = async (email: string): Promise<string> =>
    normalizeSettings(await stores.settings.get(email)).displayName;

  const accountFor = async (request: FastifyRequest): Promise<AccountCredentials> => {
    const session = request.auth!.session;
    const stored = await stores.credentials.get(session.email);
    if (stored === null) {
      await stores.sessions.delete(session.id);
      throw new AppError(401, 'SESSION_EXPIRED', 'Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.');
    }
    return { email: session.email, password: stored.password, ...(stored.server ? { server: stored.server } : {}) };
  };

  const resolveAttachments = async (email: string, ids: string[]) => {
    if (ids.length > LIMITS.maxAttachments) {
      throw errors.payloadTooLarge(`En fazla ${LIMITS.maxAttachments} ek eklenebilir.`);
    }
    const unique = [...new Set(ids)];
    const out = [];
    let total = 0;
    for (const id of unique) {
      const up = stores.uploads.get(email, id);
      if (!up) {
        throw errors.badRequest('Eklenen dosyalardan biri bulunamadı ya da süresi doldu. Lütfen dosyayı yeniden ekleyin.');
      }
      total += up.size;
      out.push({ filename: up.filename, mimeType: up.mimeType, content: up.content });
    }
    if (total > LIMITS.maxTotalAttachmentBytes) {
      throw errors.payloadTooLarge('Eklerin toplam boyutu 25 MB sınırını aşıyor. Lütfen bazı dosyaları çıkarın.');
    }
    return out;
  };

  const ensureWatch = async (email: string, account: { email: string; password: string }): Promise<void> => {
    if (watches.has(email) || watchTasks.has(email)) return;
    const task = (async () => {
      try {
        const handle = await provider.watch(account, (event) => hub.broadcast(email, event));
        if (hub.count(email) === 0) {
          handle.close();
        } else {
          watches.set(email, handle);
        }
      } catch {
        hub.broadcast(email, { type: 'connection', state: 'offline' });
      } finally {
        watchTasks.delete(email);
      }
    })();
    watchTasks.set(email, task);
    await task;
  };

  const releaseWatch = (email: string): void => {
    if (hub.count(email) > 0) return;
    const handle = watches.get(email);
    if (handle) {
      watches.delete(email);
      try {
        handle.close();
      } catch {
        // yoksay
      }
    }
  };

  app.addHook('onClose', async () => {
    await outbox.close();
    for (const handle of watches.values()) {
      try {
        handle.close();
      } catch {
        // yoksay
      }
    }
    watches.clear();
    const closable = provider as MailProvider & { close?: () => Promise<void> | void };
    try {
      await closable.close?.();
    } catch {
      // yoksay
    }
    try {
      await stores.close();
    } catch {
      // yoksay
    }
  });

  // ---- sağlık / meta ----
  app.get('/api/health', async () => ({ ok: true, provider: provider.kind }));

  app.get('/api/meta', async (): Promise<MetaInfo> => ({
    provider: provider.kind,
    customServers: config.allowCustomServers,
    defaultServer: config.imap.host && config.smtp.host ? { imap: config.imap, smtp: config.smtp } : null,
  }));

  // ---- kimlik doğrulama ----
  app.post('/api/auth/login', async (request, reply) => {
    const body = loginSchema.parse(request.body ?? {});
    const email = normalizeEmail(body.email);
    const ip = request.ip || 'bilinmeyen';
    // Hesap kilidi IP'ye bağlıdır: başkası kendi adresinden yanlış şifre deneyerek bir hesabı kilitleyemez.
    // Dağıtık denemelere karşı hesap başına daha yüksek genel bir tavan da vardır.
    const acctKey = `acct-ip:${email}|${ip}`;
    const acctGlobalKey = `acct:${email}`;
    const ipKey = `ip:${ip}`;
    const wait = Math.max(
      stores.rateLimit.retryAfterSeconds(acctKey, LOGIN_ACCOUNT_LIMIT, LOGIN_WINDOW_MS),
      stores.rateLimit.retryAfterSeconds(acctGlobalKey, LOGIN_ACCOUNT_GLOBAL_LIMIT, LOGIN_WINDOW_MS),
      stores.rateLimit.retryAfterSeconds(ipKey, LOGIN_IP_LIMIT, LOGIN_WINDOW_MS),
    );
    if (wait > 0) {
      reply.header('Retry-After', String(wait));
      throw errors.tooMany(`Çok fazla giriş denemesi yapıldı. Lütfen ${wait} saniye sonra tekrar deneyin.`, wait);
    }
    const invalid = () => new AppError(401, 'INVALID_CREDENTIALS', 'E-posta veya şifre hatalı.');
    if (!isValidEmail(email) || hasHeaderBreak(body.password) || body.password.length > 300) {
      stores.rateLimit.recordFailure(acctKey, LOGIN_WINDOW_MS);
      stores.rateLimit.recordFailure(acctGlobalKey, LOGIN_WINDOW_MS);
      stores.rateLimit.recordFailure(ipKey, LOGIN_WINDOW_MS);
      throw invalid();
    }
    let server: MailServerSettings | undefined;
    if (body.server) {
      if (!config.allowCustomServers) {
        throw errors.badRequest('Bu sunucuda özel posta sunucusu ayarı kapalı. Yöneticinizin tanımladığı sunucu kullanılır.');
      }
      server = {
        imap: { host: normalizeHost(body.server.imap.host), port: body.server.imap.port, secure: body.server.imap.secure },
        smtp: { host: normalizeHost(body.server.smtp.host), port: body.server.smtp.port, secure: body.server.smtp.secure },
        ...(body.server.username?.trim() ? { username: body.server.username.trim() } : {}),
      };
      if (server.username && hasHeaderBreak(server.username)) throw errors.badRequest('Kullanıcı adı geçersiz.');
      const problem = settingsProblem(server);
      if (problem) throw errors.badRequest(problem);
      if (!hostAllowed(server.imap.host, config.customServerAllowlist) || !hostAllowed(server.smtp.host, config.customServerAllowlist)) {
        throw errors.badRequest('Bu posta sunucusuna bağlanmaya izin verilmiyor. Yöneticinizin izin verdiği sağlayıcılardan birini kullanın.');
      }
    } else if (!config.imap.host || !config.smtp.host) {
      throw errors.badRequest('Posta sunucusu tanımlı değil. Giriş ekranındaki "Sunucu ayarları" bölümünden IMAP ve SMTP bilgilerini girin.');
    }
    let result;
    try {
      result = await provider.login(email, body.password, server);
    } catch (err) {
      // Başarısız bağlantı denemeleri de sayılır: özel sunucu alanı port taraması için kullanılamasın.
      stores.rateLimit.recordFailure(acctKey, LOGIN_WINDOW_MS);
      stores.rateLimit.recordFailure(acctGlobalKey, LOGIN_WINDOW_MS);
      stores.rateLimit.recordFailure(ipKey, LOGIN_WINDOW_MS);
      if (err instanceof MailError && err.code === 'AUTH') throw invalid();
      throw err;
    }
    stores.rateLimit.reset(acctKey);

    if (request.auth) await stores.sessions.delete(request.auth.session.id);

    const token = randomToken(32);
    const now = Date.now();
    const record: SessionRecord = {
      id: sha256Hex(token),
      email,
      csrfToken: randomToken(24),
      createdAt: now,
      lastSeen: now,
      userAgent: String(request.headers['user-agent'] ?? '').slice(0, 300),
      mustChangePassword: result.mustChangePassword,
      ...(server ? { server: { imap: server.imap.host, smtp: server.smtp.host } } : {}),
    };
    await stores.sessions.create(record, config.sessionTtlMs);
    await stores.credentials.set(email, { password: body.password, ...(server ? { server } : {}) }, config.sessionTtlMs);
    reply.setCookie(SESSION_COOKIE, token, {
      ...COOKIE_OPTS,
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    return sessionInfo(record);
  });

  app.get('/api/auth/session', { preHandler: [requireAuth] }, async (request) => {
    return sessionInfo(request.auth!.session);
  });

  app.post('/api/auth/logout', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.auth!.session;
    await stores.sessions.delete(session.id);
    const remaining = await stores.sessions.listByEmail(session.email);
    if (remaining.length === 0) await stores.credentials.delete(session.email);
    reply.clearCookie(SESSION_COOKIE, COOKIE_OPTS);
    return { ok: true };
  });

  app.post('/api/auth/change-password', { preHandler: [requireAuth] }, async (request) => {
    const body = changePasswordSchema.parse(request.body ?? {});
    const session = request.auth!.session;
    const problem = validateNewPassword(body.currentPassword, body.newPassword, body.confirmPassword);
    if (problem) throw errors.badRequest(problem);
    if (!provider.changePassword) {
      throw errors.unsupported(
        'Bu posta sağlayıcısında şifre değiştirme desteklenmiyor. Lütfen posta sağlayıcınızın kendi arayüzünü kullanın.',
      );
    }
    await provider.changePassword(session.email, body.currentPassword, body.newPassword);
    const previous = await stores.credentials.get(session.email);
    await stores.credentials.set(
      session.email,
      { password: body.newPassword, ...(previous?.server ? { server: previous.server } : {}) },
      config.sessionTtlMs,
    );
    await stores.sessions.update(session.id, { mustChangePassword: false });
    await stores.sessions.deleteOthers(session.email, session.id);
    session.mustChangePassword = false;
    return sessionInfo(session);
  });

  // ---- oturum yönetimi ----
  app.get('/api/sessions', { preHandler: activePre }, async (request) => {
    const session = request.auth!.session;
    const list = await stores.sessions.listByEmail(session.email);
    const items: SessionListItem[] = list
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .map((s) => ({
        id: s.id,
        device: deviceFromUa(s.userAgent),
        createdAt: s.createdAt,
        lastSeen: s.lastSeen,
        current: s.id === session.id,
      }));
    return { items };
  });

  app.delete('/api/sessions/:id', { preHandler: activePre }, async (request) => {
    const session = request.auth!.session;
    const { id } = request.params as { id: string };
    const deleted = await stores.sessions.deleteByIdForEmail(session.email, id);
    if (!deleted) throw errors.notFound('Oturum bulunamadı.');
    const remaining = await stores.sessions.listByEmail(session.email);
    if (remaining.length === 0) await stores.credentials.delete(session.email);
    return { ok: true, current: id === session.id };
  });

  // ---- ayarlar ----
  app.get('/api/settings', { preHandler: activePre }, async (request) => {
    const email = request.auth!.session.email;
    const stored = await stores.settings.get(email);
    return normalizeSettings(stored);
  });

  app.put('/api/settings', { preHandler: activePre }, async (request) => {
    const email = request.auth!.session.email;
    const settings: UserSettings = normalizeSettings(request.body);
    if (hasHeaderBreak(settings.signatureHtml)) throw errors.badRequest('İmza geçersiz karakter içeriyor.');
    await stores.settings.set(email, settings);
    return settings;
  });

  // ---- uçtan uca şifreleme (OpenPGP) ----
  // Sunucu yalnız açık anahtarları ve parolayla KİLİTLİ özel anahtarı saklar; şifre çözme tarayıcıda yapılır.
  const asBadRequest = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof KeyError) throw errors.badRequest(err.message);
      throw err;
    }
  };
  const armoredKey = z.string().min(40).max(MAX_ARMORED_KEY);

  app.get('/api/pgp/key', { preHandler: activePre }, async (request) => {
    return { key: await stores.keys.getOwn(request.auth!.session.email) };
  });

  app.put('/api/pgp/key', { preHandler: activePre }, async (request) => {
    const email = request.auth!.session.email;
    const body = z.object({ publicKey: armoredKey, privateKey: armoredKey }).parse(request.body ?? {});
    const pair = await asBadRequest(() => validateOwnKeyPair(body.publicKey, body.privateKey, email));
    const key = { ...pair, createdAt: Date.now() };
    await stores.keys.setOwn(email, key);
    return { key };
  });

  app.delete('/api/pgp/key', { preHandler: activePre }, async (request) => {
    await stores.keys.deleteOwn(request.auth!.session.email);
    return { ok: true };
  });

  app.get('/api/pgp/contacts', { preHandler: activePre }, async (request) => {
    return { items: await stores.keys.listContacts(request.auth!.session.email) };
  });

  app.post('/api/pgp/contacts', { preHandler: activePre }, async (request) => {
    const email = request.auth!.session.email;
    const body = z.object({ publicKey: armoredKey }).parse(request.body ?? {});
    const parsed = await asBadRequest(() => parsePublicKey(body.publicKey));
    if (parsed.emails.length === 0) throw errors.badRequest('Anahtarda e-posta adresi bulunamadı.');
    if ((await stores.keys.listContacts(email)).length >= 500) throw errors.badRequest('En fazla 500 kişi anahtarı saklanabilir.');
    const key = { fingerprint: parsed.fingerprint, emails: parsed.emails, publicKey: parsed.armored, addedAt: Date.now() };
    await stores.keys.putContact(email, key);
    return { key };
  });

  app.delete('/api/pgp/contacts/:fingerprint', { preHandler: activePre }, async (request) => {
    const { fingerprint } = request.params as { fingerprint: string };
    const removed = await stores.keys.deleteContact(request.auth!.session.email, fingerprint.toUpperCase());
    if (!removed) throw errors.notFound('Anahtar bulunamadı.');
    return { ok: true };
  });

  app.post('/api/pgp/lookup', { preHandler: activePre }, async (request) => {
    const email = request.auth!.session.email;
    const body = z.object({ emails: z.array(z.string().min(3).max(254)).min(1).max(60) }).parse(request.body ?? {});
    const wanted = [...new Set(body.emails.map((e) => e.trim().toLowerCase()))].filter(isValidEmail);
    const [own, contacts] = await Promise.all([stores.keys.getOwn(email), stores.keys.listContacts(email)]);
    type Item = { email: string; publicKey: string | null; fingerprint?: string; source?: PgpKeySource };
    const items: Item[] = [];
    const toDiscover: string[] = [];
    for (const addr of wanted) {
      if (addr === email.toLowerCase() && own) {
        items.push({ email: addr, publicKey: own.publicKey, fingerprint: own.fingerprint, source: 'kisi' });
        continue;
      }
      const saved = contacts.find((c) => c.emails.includes(addr));
      if (saved) items.push({ email: addr, publicKey: saved.publicKey, fingerprint: saved.fingerprint, source: 'kisi' });
      else toDiscover.push(addr);
    }
    // Dış arama (WKD / anahtar sunucusu) sunucuyu başka sitelere istek yapmaya araç etmesin:
    // istek başına üst sınır, kullanıcı başına hız sınırı ve sınırlı eşzamanlılık.
    if (toDiscover.length > PGP_LOOKUP_MAX_PER_REQUEST) {
      throw errors.badRequest(`Tek seferde en fazla ${PGP_LOOKUP_MAX_PER_REQUEST} alıcının anahtarı aranabilir.`);
    }
    const rlKey = `pgp-lookup:${email.toLowerCase()}`;
    if (toDiscover.length > 0) {
      const wait = stores.rateLimit.retryAfterSeconds(rlKey, PGP_LOOKUP_LIMIT - toDiscover.length + 1, PGP_LOOKUP_WINDOW_MS);
      if (wait > 0) throw errors.tooMany(`Çok fazla anahtar araması yapıldı. ${Math.ceil(wait / 60)} dakika sonra tekrar deneyin.`, wait);
      for (let i = 0; i < toDiscover.length; i += 1) stores.rateLimit.recordFailure(rlKey, PGP_LOOKUP_WINDOW_MS);
    }
    const queue = [...toDiscover];
    const worker = async () => {
      for (let addr = queue.shift(); addr !== undefined; addr = queue.shift()) {
        const found = await discoverPublicKey(addr).catch(() => null);
        items.push(
          found
            ? { email: addr, publicKey: found.key.armored, fingerprint: found.key.fingerprint, source: found.source }
            : { email: addr, publicKey: null },
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(PGP_LOOKUP_CONCURRENCY, queue.length) }, worker));
    const order = new Map(wanted.map((e, i) => [e, i]));
    items.sort((x, y) => (order.get(x.email) ?? 0) - (order.get(y.email) ?? 0));
    return { items };
  });

  // ---- klasörler / konuşmalar ----
  app.get('/api/folders', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const folders = await provider.listFolders(account);
    return { items: folders };
  });

  app.get('/api/conversations', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const q = request.query as Record<string, string | undefined>;
    const folderId = q.folder && q.folder.length <= 400 ? q.folder : 'inbox';
    const limit = parseLimit(q.limit, 40);
    const cursor = q.cursor ?? null;
    return provider.listConversations(account, folderId, { cursor, limit });
  });

  app.get('/api/conversations/:id', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const { id } = request.params as { id: string };
    return provider.getConversation(account, id);
  });

  app.get('/api/messages/:id', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const { id } = request.params as { id: string };
    return provider.getMessage(account, id);
  });

  // ---- arama ----
  app.get('/api/search', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const q = request.query as Record<string, string | undefined>;
    const text = (value: string | undefined, max: number): string | undefined => {
      const t = value?.trim();
      return t ? t.slice(0, max) : undefined;
    };
    const after = parseDateParam(q.after, 'Başlangıç');
    const before = parseDateParam(q.before, 'Bitiş');
    if (after && before && after > before) {
      throw errors.badRequest('Başlangıç tarihi bitiş tarihinden sonra olamaz.');
    }
    const hasAttachment = parseBoolParam(q.hasAttachment);
    const unread = parseBoolParam(q.unread);
    const query: SearchQuery = {
      q: text(q.q, 200),
      from: text(q.from, 200),
      subject: text(q.subject, 200),
      body: text(q.body, 200),
      after,
      before,
      hasAttachment: hasAttachment || undefined,
      unread: unread || undefined,
      folderId: q.folder && q.folder !== 'all' ? q.folder.slice(0, 400) : undefined,
      cursor: q.cursor ?? null,
      limit: parseLimit(q.limit, 30),
    };
    if (!query.q && !query.from && !query.subject && !query.body && !query.after && !query.before && !query.hasAttachment && !query.unread) {
      throw errors.badRequest('En az bir arama ölçütü girin.');
    }
    return provider.search(account, query);
  });

  // ---- iletiler: bayrak / taşıma / arşiv / çöp ----
  app.post('/api/messages/flags', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const body = flagsSchema.parse(request.body ?? {});
    if (typeof body.seen !== 'boolean' && typeof body.starred !== 'boolean') {
      throw errors.badRequest('Güncellenecek bir özellik belirtilmedi.');
    }
    await provider.setFlags(account, body.ids, { seen: body.seen, starred: body.starred });
    return { ok: true, count: body.ids.length };
  });

  app.post('/api/messages/move', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const body = moveSchema.parse(request.body ?? {});
    await provider.move(account, body.ids, body.folderId);
    return { ok: true, count: body.ids.length };
  });

  app.post('/api/messages/archive', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const body = idsSchema.parse(request.body ?? {});
    await provider.archive(account, body.ids);
    return { ok: true, count: body.ids.length };
  });

  app.post('/api/messages/trash', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const body = idsSchema.parse(request.body ?? {});
    await provider.trash(account, body.ids);
    return { ok: true, count: body.ids.length };
  });

  // ---- ekler ----
  app.get('/api/messages/:id/attachments/:attachmentId/download', { preHandler: activePre }, async (request, reply) => {
    const account = await accountFor(request);
    const { id, attachmentId } = request.params as { id: string; attachmentId: string };
    const att = await provider.getAttachment(account, id, attachmentId);
    const filename = sanitizeFilename(att.filename, 'ek');
    reply.header('Content-Type', 'application/octet-stream');
    reply.header(
      'Content-Disposition',
      `attachment; filename="${asciiFallback(filename)}"; filename*=UTF-8''${encodeRFC5987(filename)}`,
    );
    reply.header('Content-Length', String(att.content.byteLength));
    reply.header('Cache-Control', 'private, no-store');
    return reply.send(Buffer.from(att.content));
  });

  app.get('/api/messages/:id/attachments/:attachmentId/preview', { preHandler: activePre }, async (request, reply) => {
    const account = await accountFor(request);
    const { id, attachmentId } = request.params as { id: string; attachmentId: string };
    const att = await provider.getAttachment(account, id, attachmentId);
    const kind = sniffPreview(att.content);
    if (!kind) {
      throw new AppError(
        415,
        'PREVIEW_UNSUPPORTED',
        'Bu dosya türü tarayıcıda güvenle önizlenemiyor. Dosyayı indirerek açabilirsiniz.',
      );
    }
    reply.header('Content-Type', PREVIEW_MIME[kind]);
    reply.header('Content-Disposition', 'inline');
    reply.header('Content-Security-Policy', 'sandbox');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Content-Length', String(att.content.byteLength));
    return reply.send(Buffer.from(att.content));
  });

  // ---- uzak görseller (SSRF korumalı sunucu vekili) ----
  app.post('/api/messages/:id/remote-images', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const { id } = request.params as { id: string };
    const detail = await provider.getMessage(account, id);
    const urls = extractRemoteImageUrls(detail.html ?? '');
    const items: { url: string; token: string }[] = [];
    // Sıralı indirme: toplam süre sınırlı kalsın ve tek istek sunucuyu yormasın.
    for (const url of urls.slice(0, 12)) {
      try {
        const image = await fetchRemoteImage(url);
        const token = randomToken(24);
        stores.media.put(
          token,
          { email: account.email, messageId: detail.id, mimeType: image.mimeType, content: image.content, expiresAt: 0 },
          MEDIA_TTL_MS,
        );
        items.push({ url, token });
      } catch {
        // Güvenli olmayan veya erişilemeyen görseller sessizce atlanır.
      }
    }
    return { items };
  });

  app.get('/api/media/:token', { preHandler: activePre }, async (request, reply) => {
    const email = request.auth!.session.email;
    const { token } = request.params as { token: string };
    const entry = stores.media.get(token, email);
    if (!entry) throw errors.notFound('Görsel bulunamadı ya da süresi doldu.');
    reply.header('Content-Type', entry.mimeType);
    reply.header('Content-Disposition', 'inline');
    reply.header('Content-Security-Policy', 'sandbox');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=600');
    reply.header('Content-Length', String(entry.content.byteLength));
    return reply.send(Buffer.from(entry.content));
  });

  // ---- kişiler (otomatik tamamlama) ----
  app.get('/api/contacts', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const q = request.query as Record<string, string | undefined>;
    const items = await provider.getContacts(account, (q.q ?? '').slice(0, 120));
    return { items };
  });

  // ---- karalama / gönderim ----
  app.post('/api/uploads', { preHandler: activePre }, async (request) => {
    const email = request.auth!.session.email;
    const file = await request.file();
    if (!file) throw errors.badRequest('Yüklenecek dosya bulunamadı.');
    const content = await file.toBuffer();
    if (content.byteLength > LIMITS.maxTotalAttachmentBytes) {
      throw errors.payloadTooLarge('Dosya çok büyük. En fazla 25 MB yükleyebilirsiniz.');
    }
    const filename = sanitizeFilename(file.filename || 'ek', 'ek');
    const rawMime = (file.mimetype || '').toLowerCase();
    const mimeType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(rawMime) && rawMime.length <= 100 ? rawMime : 'application/octet-stream';
    const id = randomToken(12);
    const expiresAt = Date.now() + UPLOAD_TTL_MS;
    stores.uploads.put(email, { id, filename, mimeType, size: content.byteLength, content, expiresAt });
    const meta: AttachmentMeta = { id, filename, size: content.byteLength, mimeType, inline: false };
    return meta;
  });

  app.post('/api/drafts', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const parsed = draftSchema.parse(request.body ?? {});
    const draft = normalizeDraftInput(parsed);
    const attachments = await resolveAttachments(account.email, draft.attachmentIds);
    if (draft.subject.length > LIMITS.maxSubjectLength) throw errors.badRequest('Konu çok uzun.');
    const errorsFound: string[] = [];
    for (const a of [...draft.to, ...draft.cc, ...draft.bcc]) {
      const err = validateAddress(a);
      if (err && !errorsFound.includes(err)) errorsFound.push(err);
    }
    if (errorsFound.length > 0) throw errors.badRequest(errorsFound[0]!);
    draft.fromName = await displayNameFor(account.email);
    const result = await provider.saveDraft(account, draft, attachments);
    return { id: result.id };
  });

  app.delete('/api/drafts/:id', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const { id } = request.params as { id: string };
    await provider.deleteDraft(account, id);
    return { ok: true };
  });

  const handleSend = async (request: FastifyRequest, encryptedRoute: boolean) => {
    const account = await accountFor(request);
    const parsed = sendSchema.parse(request.body ?? {});
    const draft = normalizeDraftInput(parsed);
    if (encryptedRoute !== Boolean(parsed.encrypted)) {
      throw errors.badRequest(encryptedRoute ? 'Şifreli parça eksik.' : 'Şifreli postalar ayrı uç noktadan gönderilir.');
    }
    // Bekleyen gönderimler bellekte tutulur: kullanıcı başına sınırlı.
    if (outbox.countFor(account.email) >= (encryptedRoute ? MAX_PENDING_ENCRYPTED : MAX_PENDING_SENDS)) {
      throw errors.tooMany('Önceki gönderimleriniz hâlâ sürüyor. Birkaç saniye sonra tekrar deneyin.', 10);
    }
    if (parsed.encrypted) {
      // Şifreli iletide düz içerik ve sunucudaki ekler kabul edilmez: hepsi şifreli parçanın içinde olmalı.
      if (draft.html.trim() !== '' || draft.text.trim() !== '' || draft.attachmentIds.length > 0) {
        throw errors.badRequest('Şifreli postada içerik ve ekler yalnız şifreli parçada bulunabilir.');
      }
      draft.encrypted = parsed.encrypted;
    }
    const problems = validateOutbound(
      {
        subject: draft.subject,
        to: draft.to,
        cc: draft.cc,
        bcc: draft.bcc,
        attachmentIds: draft.attachmentIds,
        html: draft.html,
        inReplyTo: draft.inReplyTo,
        references: draft.references,
      },
      account.email,
    );
    if (problems.length > 0) throw errors.badRequest(problems[0]!);
    const attachments = await resolveAttachments(account.email, draft.attachmentIds);
    const message: SendInput = {
      ...draft,
      fromName: await displayNameFor(account.email),
      mode: parsed.mode as ComposeMode,
    };
    const result = outbox.enqueue(account, message, attachments, config.sendUndoMs);
    return { id: result.id, sendAt: result.sendAt, undoMs: config.sendUndoMs };
  };

  app.post('/api/send', { preHandler: activePre }, (request) => handleSend(request, false));
  // Ekler şifreli parçanın içinde geldiği için yalnız bu uçta büyük gövde kabul edilir.
  app.post('/api/send-encrypted', { preHandler: activePre, bodyLimit: LIMITS.maxEncryptedLength + 1024 * 1024 }, (request) =>
    handleSend(request, true),
  );

  app.post('/api/sends/:id/cancel', { preHandler: activePre }, async (request) => {
    const email = request.auth!.session.email;
    const { id } = request.params as { id: string };
    const result = outbox.cancel(email, id);
    if (result === 'not-found') throw new AppError(404, 'NOT_FOUND', 'Gönderim kaydı bulunamadı.');
    if (result === 'too-late') {
      throw new AppError(409, 'SEND_ALREADY_DONE', 'Posta çoktan gönderildi, geri alınamıyor.');
    }
    return { ok: true };
  });

  // ---- müşteri paneli ----
  app.get('/api/customers/:email', { preHandler: activePre }, async (request) => {
    const { email } = request.params as { email: string };
    const normalized = normalizeEmail(email);
    if (!isValidEmail(normalized)) throw errors.badRequest('Müşteri adresi geçersiz.');
    const customer = await commerce.getCustomer(normalized);
    return { customer };
  });

  // ---- canlı olaylar (SSE) ----
  app.get('/api/events', { preHandler: activePre, exposeHeadRoute: false }, async (request, reply) => {
    const session = request.auth!.session;
    const email = session.email;
    const account = await accountFor(request);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write('retry: 3000\n\n');

    const writeEvent = (event: string, data: unknown): void => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    let closed = false;
    let unsubscribe: (() => void) | null = null;
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': nabiz\n\n');
    }, 25_000);
    heartbeat.unref?.();

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe?.();
      releaseWatch(email);
      try {
        res.end();
      } catch {
        // yoksay
      }
    };
    request.raw.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    unsubscribe = hub.subscribe(email, (event) => {
      if (event.type === 'connection') writeEvent('connection', { state: event.state });
      else if (event.type === 'new-mail') writeEvent('new-mail', { folderId: event.folderId ?? 'inbox' });
      else if (event.type === 'sent') writeEvent('sent', { sendId: event.sendId, ok: event.ok, error: event.error });
      else if (event.type === 'flags') writeEvent('flags', {});
    });

    if (provider.kind === 'test') writeEvent('connection', { state: 'connected' });
    await ensureWatch(email, account);
    return reply;
  });

  // ---- bilinmeyen yollar / SPA ----
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'İşlem bulunamadı.' } });
    }
    if (config.serveWeb && (request.method === 'GET' || request.method === 'HEAD')) {
      return reply.code(200).type('text/html; charset=utf-8').sendFile('index.html');
    }
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Sayfa bulunamadı.' } });
  });

  return app;
}
