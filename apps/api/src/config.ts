import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../../..');

const boolStr = z.preprocess((v) => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(s)) return true;
    if (['0', 'false', 'no', 'off', ''].includes(s)) return false;
  }
  return v;
}, z.boolean());

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('127.0.0.1'),
  SERVE_WEB: boolStr.optional(),
  SESSION_TTL_HOURS: z.coerce.number().min(0.1).max(24 * 30).default(12),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  SEND_UNDO_SECONDS: z.coerce.number().min(0).max(120).default(10),
  IMAP_HOST: z.string().default(''),
  IMAP_PORT: z.coerce.number().int().min(1).max(65535).default(993),
  IMAP_SECURE: boolStr.default(true),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  SMTP_SECURE: boolStr.default(true),
  REDIS_URL: z.string().default(''),
  CRED_KEY: z.string().default(''),
  TRUST_PROXY: boolStr.default(false),
  ALLOW_CUSTOM_SERVERS: boolStr.default(false),
  CUSTOM_SERVER_ALLOWLIST: z.string().default(''),
});

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  host: string;
  serveWeb: boolean;
  webDist: string;
  sessionTtlMs: number;
  logLevel: string;
  sendUndoMs: number;
  imap: { host: string; port: number; secure: boolean };
  smtp: { host: string; port: number; secure: boolean };
  redisUrl: string;
  credKey: string;
  trustProxy: string | false;
  /** Kullanıcılar giriş ekranında kendi IMAP/SMTP sunucularını girebilir mi? */
  allowCustomServers: boolean;
  /** Boş değilse özel sunucu yalnız bu alan adları (ve alt alan adları) olabilir. */
  customServerAllowlist?: string[];
}

const ENV_KEYS = EnvSchema.keyof().options as string[];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // .env dosyası varsa (ve gerçek ortam değişkenleri tarafından ezilmediyse) yükle.
  if (env === process.env) {
    const envPath = path.join(repoRoot, '.env');
    if (existsSync(envPath)) {
      try {
        process.loadEnvFile(envPath);
      } catch {
        // Bozuk .env açılışta aşağıdaki doğrulamada yakalanır.
      }
    }
  }
  const picked: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) picked[key] = env[key];

  const parsed = EnvSchema.safeParse(picked);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'ortam'))];
    throw new Error(`Ortam değişkenleri geçersiz: ${fields.join(', ')}`);
  }
  const e = parsed.data;

  const config: AppConfig = {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    serveWeb: e.SERVE_WEB ?? e.NODE_ENV === 'production',
    webDist: path.join(repoRoot, 'apps/web/dist'),
    sessionTtlMs: Math.round(e.SESSION_TTL_HOURS * 3600 * 1000),
    logLevel: e.LOG_LEVEL,
    sendUndoMs: Math.round(e.SEND_UNDO_SECONDS * 1000),
    imap: { host: e.IMAP_HOST.trim(), port: e.IMAP_PORT, secure: e.IMAP_SECURE },
    smtp: { host: e.SMTP_HOST.trim(), port: e.SMTP_PORT, secure: e.SMTP_SECURE },
    redisUrl: e.REDIS_URL.trim(),
    credKey: e.CRED_KEY.trim(),
    // Yalnız aynı makinedeki ters vekilin X-Forwarded-For başlığına güvenilir.
    trustProxy: e.TRUST_PROXY ? 'loopback' : false,
    allowCustomServers: e.ALLOW_CUSTOM_SERVERS,
    customServerAllowlist: e.CUSTOM_SERVER_ALLOWLIST.split(',')
      .map((d) => d.trim().toLowerCase().replace(/^\*?\./, ''))
      .filter(Boolean),
  };

  // Oturum, şifre ve ayarlar e-posta adresine bağlıdır. Kullanıcı kendi sunucusunu seçebilirse başkasının
  // adresiyle sahte sunucuya giriş yapıp, gerçek sahibi girince onun kutusuna erişebilir.
  if (config.nodeEnv === 'production' && config.allowCustomServers) {
    throw new Error('ALLOW_CUSTOM_SERVERS=1 üretimde kullanılamaz. IMAP_HOST ve SMTP_HOST tanımlayın.');
  }
  if (!config.allowCustomServers && (!config.imap.host || !config.smtp.host)) {
    throw new Error(
      'IMAP_HOST ve SMTP_HOST tanımlı değil. Bunları .env dosyasına girin.',
    );
  }
  if (config.redisUrl) {
    if (!config.credKey) throw new Error('REDIS_URL kullanılırken CRED_KEY zorunlu (openssl rand -base64 32).');
    if (Buffer.from(config.credKey, 'base64').length !== 32) {
      throw new Error('CRED_KEY 32 baytlık anahtarın base64 hali olmalı (openssl rand -base64 32).');
    }
  } else if (!config.credKey) {
    // Redis yoksa kimlik bilgileri yalnız bellekte durur; süreç ömrü boyunca geçerli rastgele bir anahtarla şifrelenir.
    config.credKey = randomBytes(32).toString('base64');
  }
  return config;
}
