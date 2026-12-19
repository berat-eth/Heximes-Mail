import type { PgpContactKey, PgpOwnKey, SessionRecord, UserSettings } from '@heximes/shared';
import type Redis from 'ioredis';
import { decryptJson, encryptJson, sha256Hex } from '../lib/crypto';
import {
  createMemoryMediaStore,
  createMemoryRateLimiter,
  createMemoryUploadStore,
} from './memory';
import type {
  CredentialStore,
  KeyStore,
  StoredCredential,
  SessionStore,
  SettingsStore,
  Stores,
} from './types';

// Ayarlar ve PGP anahtarları eski anahtarlarında kalır (kullanıcı ayarlarını kaybetmesin);
// oturum ve hesap sırları v2'ye taşındı: eski oturumlar yeniden giriş ister.
const NS = 'hp:v1';
const NS_SESSION = 'hp:v2';
const INDEX_TTL_MS = 31 * 24 * 60 * 60 * 1000;

function emailKey(email: string): string {
  return sha256Hex(email.trim().toLowerCase()).slice(0, 32);
}

/** Karşılaştır-ve-yaz: kayıt okunduğu günden beri değişmediyse yazar (WATCH yerine; ortak bağlantıda güvenli). */
const CAS_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if cur ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[1]) return 1 end
local ttl = tonumber(ARGV[3])
if ttl <= 0 then ttl = redis.call('PTTL', KEYS[1]) end
if ttl > 0 then redis.call('SET', KEYS[1], ARGV[2], 'PX', ttl) else redis.call('SET', KEYS[1], ARGV[2]) end
return 1
`;

export function createRedisSessionStore(redis: Redis): SessionStore {
  const sessKey = (id: string) => `${NS_SESSION}:sess:${id}`;
  const acctKey = (accountId: string) => `${NS_SESSION}:acct:${accountId}:sess`;

  const parse = (raw: string | null): SessionRecord | null => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SessionRecord;
    } catch {
      return null;
    }
  };
  const addIndex = async (rec: SessionRecord): Promise<void> => {
    const multi = redis.multi();
    for (const a of rec.accounts) multi.sadd(acctKey(a.id), rec.id).pexpire(acctKey(a.id), INDEX_TTL_MS);
    await multi.exec();
  };

  const store: SessionStore = {
    async create(rec, ttlMs) {
      await addIndex(rec);
      await redis.set(sessKey(rec.id), JSON.stringify(rec), 'PX', ttlMs);
    },
    async get(id) {
      return parse(await redis.get(sessKey(id)));
    },
    async touch(id, now, ttlMs) {
      const rec = parse(await redis.get(sessKey(id)));
      if (!rec) return;
      if (now - rec.lastSeen > 30_000) {
        await store.mutate(id, (r) => ({ ...r, lastSeen: now }), ttlMs);
      } else {
        await redis.pexpire(sessKey(id), ttlMs);
      }
    },
    async mutate(id, fn, ttlMs) {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        // Çakışmada kısa, rastgele bekleme: eşzamanlı yazanlar sırayla geçer.
        if (attempt > 0) await new Promise((r) => setTimeout(r, Math.random() * 5 * Math.min(attempt, 6)));
        const raw = await redis.get(sessKey(id));
        const rec = parse(raw);
        if (!raw || !rec) return null;
        const next = fn(structuredClone(rec));
        if (next === undefined) return rec;
        // Önce yeni hesapların dizini (fazlalık zararsız), yazımdan sonra çıkanların dizini temizlenir.
        if (next) await addIndex(next);
        const ok = await redis.eval(CAS_SCRIPT, 1, sessKey(id), raw, next ? JSON.stringify(next) : '', String(ttlMs ?? 0));
        if (ok !== 1) continue;
        const kept = new Set((next?.accounts ?? []).map((a) => a.id));
        const removed = rec.accounts.filter((a) => !kept.has(a.id));
        if (removed.length > 0) {
          const multi = redis.multi();
          for (const a of removed) multi.srem(acctKey(a.id), id);
          await multi.exec();
        }
        return next;
      }
      throw new Error('Oturum kaydı güncellenemedi (çakışma).');
    },
    async delete(id) {
      const rec = parse(await redis.get(sessKey(id)));
      const multi = redis.multi().del(sessKey(id));
      if (rec) for (const a of rec.accounts) multi.srem(acctKey(a.id), id);
      await multi.exec();
    },
    async listByAccount(accountId) {
      const ids = await redis.smembers(acctKey(accountId));
      if (ids.length === 0) return [];
      const values = await redis.mget(ids.map(sessKey));
      const out: SessionRecord[] = [];
      const stale: string[] = [];
      ids.forEach((id, i) => {
        const rec = parse(values[i] ?? null);
        if (rec?.accounts.some((a) => a.id === accountId)) out.push(rec);
        else stale.push(id);
      });
      if (stale.length > 0) await redis.srem(acctKey(accountId), ...stale);
      return out;
    },
  };
  return store;
}

export function createRedisCredentialStore(redis: Redis, key: Buffer): CredentialStore {
  const credKey = (sid: string, email: string) =>
    `${NS_SESSION}:cred:${sha256Hex(`${sid}|${email.trim().toLowerCase()}`).slice(0, 32)}`;
  return {
    async set(sid, email, credential, ttlMs) {
      await redis.set(credKey(sid, email), encryptJson(key, credential), 'PX', ttlMs);
    },
    async get(sid, email) {
      const raw = await redis.get(credKey(sid, email));
      if (!raw) return null;
      const parsed = decryptJson<StoredCredential>(key, raw);
      return parsed && typeof parsed.password === 'string' ? parsed : null;
    },
    async touch(sid, email, ttlMs) {
      await redis.pexpire(credKey(sid, email), ttlMs);
    },
    async delete(sid, email) {
      await redis.del(credKey(sid, email));
    },
  };
}

function createRedisSettingsStore(redis: Redis): SettingsStore {
  const key = (email: string) => `${NS}:settings:${emailKey(email)}`;
  return {
    async get(email) {
      const raw = await redis.get(key(email));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as UserSettings;
      } catch {
        return null;
      }
    },
    async set(email, settings) {
      await redis.set(key(email), JSON.stringify(settings));
    },
  };
}

function createRedisKeyStore(redis: Redis): KeyStore {
  const ownKey = (email: string) => `${NS}:pgp:own:${emailKey(email)}`;
  const contactsKey = (email: string) => `${NS}:pgp:contacts:${emailKey(email)}`;
  const parse = <T>(raw: string | null): T | null => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  };
  return {
    async getOwn(email) {
      return parse<PgpOwnKey>(await redis.get(ownKey(email)));
    },
    async setOwn(email, key) {
      await redis.set(ownKey(email), JSON.stringify(key));
    },
    async deleteOwn(email) {
      await redis.del(ownKey(email));
    },
    async listContacts(email) {
      const all = await redis.hvals(contactsKey(email));
      return all
        .map((v) => parse<PgpContactKey>(v))
        .filter((v): v is PgpContactKey => v !== null)
        .sort((a, b) => b.addedAt - a.addedAt);
    },
    async putContact(email, key) {
      await redis.hset(contactsKey(email), key.fingerprint, JSON.stringify(key));
    },
    async deleteContact(email, fingerprint) {
      return (await redis.hdel(contactsKey(email), fingerprint)) > 0;
    },
  };
}

export function createRedisStores(redis: Redis, credKey: Buffer): Stores {
  return {
    sessions: createRedisSessionStore(redis),
    credentials: createRedisCredentialStore(redis, credKey),
    settings: createRedisSettingsStore(redis),
    keys: createRedisKeyStore(redis),
    uploads: createMemoryUploadStore(),
    media: createMemoryMediaStore(),
    rateLimit: createMemoryRateLimiter(),
    async close() {
      try {
        await redis.quit();
      } catch {
        redis.disconnect();
      }
    },
  };
}
