import Fastify, {
  type FastifyInstance,
  type FastifyReply,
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
  ACCOUNT_COLORS,
  LIMITS,
  MAX_ACCOUNTS,
  STARRED_FOLDER_ID,
  labelOfFolder,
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
  type SessionAccount,
  type SessionInfo,
  type SessionListItem,
  type SessionRecord,
  type UserSettings,
  type WatchHandle,
} from '@heximes/shared';
import { loadConfig, type AppConfig } from './config';
import { accountIdFor, connectionKey } from './lib/account';
import { randomToken, safeEqual, sha256Hex } from './lib/crypto';
import { KeyError, MAX_ARMORED_KEY, discoverPublicKey, parsePublicKey, validateOwnKeyPair } from './lib/pgp-keys';
import { hostAllowed, normalizeHost, settingsProblem } from './lib/server-guard';
import { AppError, MailError, errors } from './lib/errors';
import { PREVIEW_MIME, sniffPreview } from './lib/preview';
import { createMailProvider } from './mail/factory';
import { Outbox, type OutboxOwner } from './mail/outbox';
import { fetchRemoteImage } from './media/proxy';
import { createStores, type Stores, type StoredCredential } from './stores';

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
    auth: { session: SessionRecord; account: SessionAccount | null } | null;
  }
}

type Subscriber = (event: MailEvent) => void;

/** Açık bir SSE akışı: oturumun tüm hesaplarının olaylarını taşır, hesap kimliğiyle etiketler. */
interface SseStream {
  sessionId: string;
  /** hesap kimliği → aboneliği bırakan işlev */
  subs: Map<string, () => void>;
  send(accountId: string, event: string, data: Record<string, unknown>): void;
  close(): void;
}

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
  const streams = new Map<string, Set<SseStream>>();
  const outbox = new Outbox(provider, (owner, result) => {
    for (const st of streams.get(owner.sessionId) ?? []) {
      st.send(owner.accountId, 'sent', { sendId: result.sendId, ok: result.ok, error: result.error });
    }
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
          // Oturumun ve içindeki her hesap sırrının süresi birlikte uzar.
          await stores.sessions.touch(id, now, config.sessionTtlMs);
          await Promise.all(rec.accounts.map((a) => stores.credentials.touch(id, a.email, config.sessionTtlMs)));
          rec.lastSeen = now;
        }
        request.auth = { session: rec, account: null };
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
  // İstek hangi hesap için? Başlık (x-hp-account) ya da tarayıcının başlıksız açtığı adresler için `hesap`
  // sorgu parametresi. Tek yerde çözülür; belirsizse asla başka hesaba düşülmez.
  const resolveAccount = async (request: FastifyRequest): Promise<void> => {
    const auth = request.auth;
    if (!auth) throw errors.unauthorized();
    const header = request.headers['x-hp-account'];
    const query = (request.query as Record<string, unknown> | undefined)?.hesap;
    if (Array.isArray(header) || (query !== undefined && typeof query !== 'string')) {
      throw errors.badRequest('Hesap bilgisi geçersiz.');
    }
    if (header !== undefined && query !== undefined && header !== query) {
      throw errors.badRequest('Hesap bilgisi tutarsız.');
    }
    const id = header ?? query;
    const accounts = auth.session.accounts;
    if (id === undefined) {
      if (accounts.length !== 1) throw new AppError(400, 'ACCOUNT_REQUIRED', 'İşlemin hangi hesap için yapılacağı belirtilmedi.');
      auth.account = accounts[0]!;
      return;
    }
    const found = accounts.find((a) => a.id === id);
    if (!found) throw new AppError(403, 'ACCOUNT_NOT_IN_SESSION', 'Bu hesap oturumunuzda bulunmuyor. Lütfen hesabı yeniden ekleyin.');
    auth.account = found;
  };
  const requireActiveAccount = async (request: FastifyRequest): Promise<void> => {
    if (request.auth?.account?.mustChangePassword) {
      throw new AppError(
        403,
        'PASSWORD_CHANGE_REQUIRED',
        'Devam etmek için önce şifrenizi değiştirmeniz gerekiyor.',
      );
    }
  };
  const accountPre = [requireAuth, resolveAccount];
  const activePre = [requireAuth, resolveAccount, requireActiveAccount];
  const acct = (request: FastifyRequest): SessionAccount => request.auth!.account!;

  const sessionInfo = (session: SessionRecord): SessionInfo => ({
    accounts: session.accounts,
    csrfToken: session.csrfToken,
    provider: provider.kind,
  });

  const displayNameFor = async (email: string): Promise<string> =>
    normalizeSettings(await stores.settings.get(email)).displayName;

  // ---- oturum / hesap yaşam döngüsü ----
  const closeStreams = (sessionId: string): void => {
    for (const st of [...(streams.get(sessionId) ?? [])]) st.close();
  };
  const detachAccount = (sessionId: string, accountId: string): void => {
    for (const st of streams.get(sessionId) ?? []) {
      st.subs.get(accountId)?.();
      st.subs.delete(accountId);
    }
  };
  /** Oturumu, tüm hesap sırlarını ve açık akışlarını siler. */
  const endSession = async (rec: SessionRecord): Promise<void> => {
    await stores.sessions.delete(rec.id);
    await Promise.all(rec.accounts.map((a) => stores.credentials.delete(rec.id, a.email)));
    stores.uploads.dropSession(rec.id);
    closeStreams(rec.id);
  };
  /** Bir hesabı yalnız o oturumdan çıkarır; oturumda başka hesap yoksa oturum da biter. */
  const removeAccountFrom = async (
    sessionId: string,
    accountId: string,
  ): Promise<{ removed: boolean; ended: boolean }> => {
    const state: { email?: string; ended: boolean } = { ended: false };
    await stores.sessions.mutate(sessionId, (r) => {
      state.email = undefined;
      state.ended = false;
      const found = r.accounts.find((a) => a.id === accountId);
      if (!found) return undefined;
      state.email = found.email;
      r.accounts = r.accounts.filter((a) => a.id !== accountId);
      if (r.accounts.length === 0) {
        state.ended = true;
        return null;
      }
      return r;
    });
    if (state.email === undefined) return { removed: false, ended: false };
    await stores.credentials.delete(sessionId, state.email);
    const { ended } = state;
    if (ended) {
      stores.uploads.dropSession(sessionId);
      closeStreams(sessionId);
    } else {
      detachAccount(sessionId, accountId);
    }
    return { removed: true, ended };
  };

  const accountFor = async (request: FastifyRequest): Promise<AccountCredentials> => {
    const session = request.auth!.session;
    const account = acct(request);
    const stored = await stores.credentials.get(session.id, account.email);
    if (stored === null) {
      // Yalnız bu hesabın sırrı bitti: diğer hesaplar etkilenmez.
      const { ended } = await removeAccountFrom(session.id, account.id);
      if (ended) throw new AppError(401, 'SESSION_EXPIRED', 'Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.');
      throw new AppError(403, 'ACCOUNT_EXPIRED', 'Bu hesabın oturumu doldu. Lütfen hesabı yeniden ekleyin.');
    }
    return { email: account.email, password: stored.password, ...(stored.server ? { server: stored.server } : {}) };
  };

  const resolveAttachments = async (sessionId: string, ids: string[]) => {
    if (ids.length > LIMITS.maxAttachments) {
      throw errors.payloadTooLarge(`En fazla ${LIMITS.maxAttachments} ek eklenebilir.`);
    }
    const unique = [...new Set(ids)];
    const out = [];
    let total = 0;
    for (const id of unique) {
      const up = stores.uploads.get(sessionId, id);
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

  const ensureWatch = async (key: string, account: AccountCredentials): Promise<void> => {
    if (watches.has(key) || watchTasks.has(key)) return;
    const task = (async () => {
      try {
        const handle = await provider.watch(account, (event) => hub.broadcast(key, event));
        if (hub.count(key) === 0) {
          handle.close();
        } else {
          watches.set(key, handle);
        }
      } catch {
        hub.broadcast(key, { type: 'connection', state: 'offline' });
      } finally {
        watchTasks.delete(key);
      }
    })();
    watchTasks.set(key, task);
    await task;
  };

  const releaseWatch = (key: string): void => {
    if (hub.count(key) > 0) return;
    const handle = watches.get(key);
    if (handle) {
      watches.delete(key);
      try {
        handle.close();
      } catch {
        // yoksay
      }
    }
  };

  app.addHook('onClose', async () => {
    for (const set of [...streams.values()]) for (const st of [...set]) st.close();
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
  /** Giriş ve hesap ekleme için ortak doğrulama: hız sınırı, sunucu denetimi ve gerçek IMAP girişi. */
  const authenticate = async (request: FastifyRequest, reply: FastifyReply, body: z.infer<typeof loginSchema>) => {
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
    const account: SessionAccount = {
      id: accountIdFor(email),
      email,
      mustChangePassword: result.mustChangePassword,
      ...(server ? { server: { imap: server.imap.host, smtp: server.smtp.host } } : {}),
    };
    const credential: StoredCredential = { password: body.password, ...(server ? { server } : {}) };
    return { account, credential };
  };

  const setSessionCookie = (reply: FastifyReply, token: string): void => {
    reply.setCookie(SESSION_COOKIE, token, { ...COOKIE_OPTS, maxAge: Math.floor(config.sessionTtlMs / 1000) });
  };

  app.post('/api/auth/login', async (request, reply) => {
    const { account, credential } = await authenticate(request, reply, loginSchema.parse(request.body ?? {}));

    if (request.auth) await endSession(request.auth.session);

    const token = randomToken(32);
    const now = Date.now();
    const record: SessionRecord = {
      id: sha256Hex(token),
      accounts: [account],
      csrfToken: randomToken(24),
      createdAt: now,
      lastSeen: now,
      userAgent: String(request.headers['user-agent'] ?? '').slice(0, 300),
    };
    await stores.sessions.create(record, config.sessionTtlMs);
    await stores.credentials.set(record.id, account.email, credential, config.sessionTtlMs);
    setSessionCookie(reply, token);
    return sessionInfo(record);
  });

  app.get('/api/auth/session', { preHandler: [requireAuth] }, async (request) => {
    return sessionInfo(request.auth!.session);
  });

  // Oturuma hesap ekler. Yetki arttığı için oturum anahtarı döndürülür (yeni çerez + yeni CSRF belirteci).
  app.post('/api/accounts', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.auth!.session;
    const body = loginSchema.parse(request.body ?? {});
    const wantedId = accountIdFor(normalizeEmail(body.email));
    if (session.accounts.length >= MAX_ACCOUNTS && !session.accounts.some((a) => a.id === wantedId)) {
      throw errors.badRequest(`En fazla ${MAX_ACCOUNTS} hesap eklenebilir.`);
    }
    const { account, credential } = await authenticate(request, reply, body);

    const current = await stores.sessions.mutate(session.id, (r) => {
      const others = r.accounts.filter((a) => a.id !== account.id);
      if (others.length >= MAX_ACCOUNTS) throw errors.badRequest(`En fazla ${MAX_ACCOUNTS} hesap eklenebilir.`);
      r.accounts = [...others, account];
      return r;
    });
    if (!current) throw errors.unauthorized();

    const token = randomToken(32);
    const next: SessionRecord = { ...current, id: sha256Hex(token), csrfToken: randomToken(24), lastSeen: Date.now() };
    // Sırlar yeni oturum kimliğine taşınır; sırrı bitmiş hesap listeden düşer.
    const kept: SessionAccount[] = [];
    for (const a of current.accounts) {
      const secret = a.id === account.id ? credential : await stores.credentials.get(current.id, a.email);
      if (!secret) continue;
      await stores.credentials.set(next.id, a.email, secret, config.sessionTtlMs);
      kept.push(a);
    }
    next.accounts = kept;
    await stores.sessions.create(next, config.sessionTtlMs);
    stores.uploads.move(current.id, next.id);
    await endSession(current);
    setSessionCookie(reply, token);
    return sessionInfo(next);
  });

  app.delete('/api/accounts/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.auth!.session;
    const { id } = request.params as { id: string };
    const { removed, ended } = await removeAccountFrom(session.id, id);
    if (!removed) throw new AppError(403, 'ACCOUNT_NOT_IN_SESSION', 'Bu hesap oturumunuzda bulunmuyor.');
    if (ended) reply.clearCookie(SESSION_COOKIE, COOKIE_OPTS);
    return { ok: true, ended };
  });

  // Tüm hesaplardan çıkış: oturum ve içindeki bütün hesap sırları silinir.
  app.post('/api/auth/logout', { preHandler: [requireAuth] }, async (request, reply) => {
    await endSession(request.auth!.session);
    reply.clearCookie(SESSION_COOKIE, COOKIE_OPTS);
    return { ok: true };
  });

  app.post('/api/auth/change-password', { preHandler: accountPre }, async (request) => {
    const body = changePasswordSchema.parse(request.body ?? {});
    const session = request.auth!.session;
    const account = acct(request);
    const problem = validateNewPassword(body.currentPassword, body.newPassword, body.confirmPassword);
    if (problem) throw errors.badRequest(problem);
    if (!provider.changePassword) {
      throw errors.unsupported(
        'Bu posta sağlayıcısında şifre değiştirme desteklenmiyor. Lütfen posta sağlayıcınızın kendi arayüzünü kullanın.',
      );
    }
    await provider.changePassword(account.email, body.currentPassword, body.newPassword);
    const previous = await stores.credentials.get(session.id, account.email);
    await stores.credentials.set(
      session.id,
      account.email,
      { password: body.newPassword, ...(previous?.server ? { server: previous.server } : {}) },
      config.sessionTtlMs,
    );
    const updated = await stores.sessions.mutate(session.id, (r) => {
      const a = r.accounts.find((x) => x.id === account.id);
      if (a) a.mustChangePassword = false;
      return r;
    });
    // Eski şifreyi taşıyan diğer oturumlardan yalnız bu hesap çıkarılır.
    for (const other of await stores.sessions.listByAccount(account.id)) {
      if (other.id !== session.id) await removeAccountFrom(other.id, account.id);
    }
    return sessionInfo(updated ?? session);
  });

  // ---- oturum yönetimi ----
  // Liste, seçili hesabı içeren oturumlardır; bir cihazı sonlandırmak yalnız bu hesabı o oturumdan çıkarır.
  app.get('/api/sessions', { preHandler: activePre }, async (request) => {
    const session = request.auth!.session;
    const list = await stores.sessions.listByAccount(acct(request).id);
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

  app.delete('/api/sessions/:id', { preHandler: activePre }, async (request, reply) => {
    const session = request.auth!.session;
    const { id } = request.params as { id: string };
    const { removed, ended } = await removeAccountFrom(id, acct(request).id);
    if (!removed) throw errors.notFound('Oturum bulunamadı.');
    if (id === session.id && ended) reply.clearCookie(SESSION_COOKIE, COOKIE_OPTS);
    return { ok: true, current: id === session.id, ended };
  });

  // ---- ayarlar ----
  // Renk seçilmediyse oturumdaki sıraya göre verilir: yan yana hesaplar aynı renge düşmez.
  const defaultColor = (request: FastifyRequest): number =>
    request.auth!.session.accounts.findIndex((a) => a.id === acct(request).id) % ACCOUNT_COLORS;
  app.get('/api/settings', { preHandler: activePre }, async (request) => {
    const account = acct(request);
    const stored = await stores.settings.get(account.email);
    return normalizeSettings(stored, defaultColor(request));
  });

  app.put('/api/settings', { preHandler: activePre }, async (request) => {
    const account = acct(request);
    const settings: UserSettings = normalizeSettings(request.body, defaultColor(request));
    if (hasHeaderBreak(settings.signatureHtml)) throw errors.badRequest('İmza geçersiz karakter içeriyor.');
    await stores.settings.set(account.email, settings);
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
    return { key: await stores.keys.getOwn(acct(request).email) };
  });

  app.put('/api/pgp/key', { preHandler: activePre }, async (request) => {
    const email = acct(request).email;
    const body = z.object({ publicKey: armoredKey, privateKey: armoredKey }).parse(request.body ?? {});
    const pair = await asBadRequest(() => validateOwnKeyPair(body.publicKey, body.privateKey, email));
    const key = { ...pair, createdAt: Date.now() };
    await stores.keys.setOwn(email, key);
    return { key };
  });

  app.delete('/api/pgp/key', { preHandler: activePre }, async (request) => {
    await stores.keys.deleteOwn(acct(request).email);
    return { ok: true };
  });

  app.get('/api/pgp/contacts', { preHandler: activePre }, async (request) => {
    return { items: await stores.keys.listContacts(acct(request).email) };
  });

  app.post('/api/pgp/contacts', { preHandler: activePre }, async (request) => {
    const email = acct(request).email;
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
    const removed = await stores.keys.deleteContact(acct(request).email, fingerprint.toUpperCase());
    if (!removed) throw errors.notFound('Anahtar bulunamadı.');
    return { ok: true };
  });

  app.post('/api/pgp/lookup', { preHandler: activePre }, async (request) => {
    const email = acct(request).email;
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
    if (body.folderId === STARRED_FOLDER_ID || labelOfFolder(body.folderId)) {
      throw errors.badRequest('Sanal klasöre taşıma yapılamaz.');
    }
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
  const mediaOwner = (request: FastifyRequest): string => `${request.auth!.session.id}:${acct(request).id}`;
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
          { owner: mediaOwner(request), messageId: detail.id, mimeType: image.mimeType, content: image.content, expiresAt: 0 },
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
    const { token } = request.params as { token: string };
    const entry = stores.media.get(token, mediaOwner(request));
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
    stores.uploads.put(request.auth!.session.id, { id, filename, mimeType, size: content.byteLength, content, expiresAt });
    const meta: AttachmentMeta = { id, filename, size: content.byteLength, mimeType, inline: false };
    return meta;
  });

  app.post('/api/drafts', { preHandler: activePre }, async (request) => {
    const account = await accountFor(request);
    const parsed = draftSchema.parse(request.body ?? {});
    const draft = normalizeDraftInput(parsed);
    const attachments = await resolveAttachments(request.auth!.session.id, draft.attachmentIds);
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
    const attachments = await resolveAttachments(request.auth!.session.id, draft.attachmentIds);
    const message: SendInput = {
      ...draft,
      fromName: await displayNameFor(account.email),
      mode: parsed.mode as ComposeMode,
    };
    const owner: OutboxOwner = { sessionId: request.auth!.session.id, accountId: acct(request).id };
    const result = outbox.enqueue(account, message, attachments, config.sendUndoMs, owner);
    return { id: result.id, sendAt: result.sendAt, undoMs: config.sendUndoMs };
  };

  app.post('/api/send', { preHandler: activePre }, (request) => handleSend(request, false));
  // Ekler şifreli parçanın içinde geldiği için yalnız bu uçta büyük gövde kabul edilir.
  app.post('/api/send-encrypted', { preHandler: activePre, bodyLimit: LIMITS.maxEncryptedLength + 1024 * 1024 }, (request) =>
    handleSend(request, true),
  );

  app.post('/api/sends/:id/cancel', { preHandler: activePre }, async (request) => {
    const { id } = request.params as { id: string };
    const result = outbox.cancel({ sessionId: request.auth!.session.id, accountId: acct(request).id }, id);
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
  // Sekme başına tek akış; oturumdaki tüm hesapların olayları `hesap` kimliğiyle etiketli gelir.
  app.get('/api/events', { preHandler: [requireAuth], exposeHeadRoute: false }, async (request, reply) => {
    const session = request.auth!.session;
    const targets: { account: SessionAccount; creds: AccountCredentials }[] = [];
    for (const a of session.accounts) {
      if (a.mustChangePassword) continue;
      const stored = await stores.credentials.get(session.id, a.email);
      if (!stored) continue;
      targets.push({ account: a, creds: { email: a.email, password: stored.password, ...(stored.server ? { server: stored.server } : {}) } });
    }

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
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': nabiz\n\n');
    }, 25_000);
    heartbeat.unref?.();

    const stream: SseStream = {
      sessionId: session.id,
      subs: new Map(),
      send: (accountId, event, data) => {
        // Oturumdan çıkarılmış hesabın olayı bu akışa gitmez.
        if (stream.subs.has(accountId)) writeEvent(event, { hesap: accountId, ...data });
      },
      close: () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        for (const off of stream.subs.values()) off();
        stream.subs.clear();
        const set = streams.get(session.id);
        set?.delete(stream);
        if (set?.size === 0) streams.delete(session.id);
        try {
          res.end();
        } catch {
          // yoksay
        }
      },
    };
    let set = streams.get(session.id);
    if (!set) streams.set(session.id, (set = new Set()));
    set.add(stream);
    request.raw.on('close', stream.close);
    res.on('close', stream.close);
    res.on('error', stream.close);

    for (const { account, creds } of targets) {
      const key = connectionKey(creds);
      const off = hub.subscribe(key, (event) => {
        if (event.type === 'connection') stream.send(account.id, 'connection', { state: event.state });
        else if (event.type === 'new-mail') stream.send(account.id, 'new-mail', { folderId: event.folderId ?? 'inbox' });
        else if (event.type === 'flags') stream.send(account.id, 'flags', {});
      });
      stream.subs.set(account.id, () => {
        off();
        releaseWatch(key);
      });
      if (provider.kind === 'test') stream.send(account.id, 'connection', { state: 'connected' });
    }
    await Promise.all(targets.map(({ creds }) => ensureWatch(connectionKey(creds), creds)));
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
