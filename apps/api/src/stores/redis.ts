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

const NS = 'hp:v1';

function emailKey(email: string): string {
  return sha256Hex(email.trim().toLowerCase()).slice(0, 32);
}

function createRedisSessionStore(redis: Redis): SessionStore {
  const sessKey = (id: string) => `${NS}:sess:${id}`;
  const userKey = (email: string) => `${NS}:user:${emailKey(email)}:sess`;
  const ttlSec = (ttlMs: number) => Math.max(1, Math.ceil(ttlMs / 1000));

  const parse = (raw: string | null): SessionRecord | null => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SessionRecord;
    } catch {
      return null;
    }
  };

  return {
    async create(rec, ttlMs) {
      await redis
        .multi()
        .set(sessKey(rec.id), JSON.stringify(rec), 'PX', ttlMs)
        .sadd(userKey(rec.email), rec.id)
        .expire(userKey(rec.email), ttlSec(ttlMs))
        .exec();
    },
    async get(id) {
      return parse(await redis.get(sessKey(id)));
    },
    async touch(id, now, ttlMs) {
      const rec = parse(await redis.get(sessKey(id)));
      if (!rec) return;
      if (now - rec.lastSeen > 30_000) {
        rec.lastSeen = now;
        await redis.set(sessKey(id), JSON.stringify(rec), 'PX', ttlMs);
      } else {
        await redis.pexpire(sessKey(id), ttlMs);
      }
    },
    async update(id, patch) {
      const rec = parse(await redis.get(sessKey(id)));
      if (!rec) return;
      Object.assign(rec, patch);
      await redis.set(sessKey(id), JSON.stringify(rec), 'KEEPTTL');
    },
    async delete(id) {
      const rec = parse(await redis.get(sessKey(id)));
      const multi = redis.multi().del(sessKey(id));
      if (rec) multi.srem(userKey(rec.email), id);
      await multi.exec();
    },
    async listByEmail(email) {
      const ids = await redis.smembers(userKey(email));
      if (ids.length === 0) return [];
      const values = await redis.mget(ids.map(sessKey));
      const out: SessionRecord[] = [];
      const stale: string[] = [];
      ids.forEach((id, i) => {
        const rec = parse(values[i] ?? null);
        if (rec) out.push(rec);
        else stale.push(id);
      });
      if (stale.length > 0) await redis.srem(userKey(email), ...stale);
      return out;
    },
    async deleteOthers(email, keepId) {
      const list = await this.listByEmail(email);
      const ids = list.filter((s) => s.id !== keepId).map((s) => s.id);
      if (ids.length === 0) return 0;
      await redis.multi().del(...ids.map(sessKey)).srem(userKey(email), ...ids).exec();
      return ids.length;
    },
    async deleteByIdForEmail(email, id) {
      const rec = parse(await redis.get(sessKey(id)));
      if (!rec || rec.email !== email) return false;
      await redis.multi().del(sessKey(id)).srem(userKey(email), id).exec();
      return true;
    },
  };
}

function createRedisCredentialStore(redis: Redis, key: Buffer): CredentialStore {
  const credKey = (email: string) => `${NS}:cred:${emailKey(email)}`;
  return {
    async set(email, credential, ttlMs) {
      await redis.set(credKey(email), encryptJson(key, credential), 'PX', ttlMs);
    },
    async get(email) {
      const raw = await redis.get(credKey(email));
      if (!raw) return null;
      const parsed = decryptJson<StoredCredential>(key, raw);
      return parsed && typeof parsed.password === 'string' ? parsed : null;
    },
    async touch(email, ttlMs) {
      await redis.pexpire(credKey(email), ttlMs);
    },
    async delete(email) {
      await redis.del(credKey(email));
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
