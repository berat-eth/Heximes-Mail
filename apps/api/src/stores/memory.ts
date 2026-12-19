import type { PgpContactKey, PgpOwnKey, SessionRecord, UserSettings } from '@heximes/shared';
import { decryptJson, encryptJson } from '../lib/crypto';
import type {
  CredentialStore,
  KeyStore,
  StoredCredential,
  MediaEntry,
  MediaStore,
  RateLimiter,
  SessionStore,
  SettingsStore,
  Stores,
  StoredUpload,
  UploadStore,
} from './types';

function prune<T extends { expiresAt: number }>(map: Map<string, T>, now: number): void {
  for (const [key, value] of map) if (value.expiresAt <= now) map.delete(key);
}

export function createMemorySessionStore(): SessionStore {
  const map = new Map<string, SessionRecord & { expiresAt: number }>();

  const strip = (rec: SessionRecord & { expiresAt: number }): SessionRecord => {
    const { expiresAt: _expiresAt, ...rest } = rec;
    return rest;
  };

  return {
    async create(rec, ttlMs) {
      map.set(rec.id, { ...rec, expiresAt: Date.now() + ttlMs });
    },
    async get(id) {
      const rec = map.get(id);
      if (!rec) return null;
      if (rec.expiresAt <= Date.now()) {
        map.delete(id);
        return null;
      }
      return strip(rec);
    },
    async touch(id, now, ttlMs) {
      const rec = map.get(id);
      if (!rec) return;
      rec.expiresAt = now + ttlMs;
      if (now - rec.lastSeen > 30_000) rec.lastSeen = now;
    },
    async update(id, patch) {
      const rec = map.get(id);
      if (rec) Object.assign(rec, patch);
    },
    async delete(id) {
      map.delete(id);
    },
    async listByEmail(email) {
      const now = Date.now();
      const out: SessionRecord[] = [];
      for (const [id, rec] of map) {
        if (rec.expiresAt <= now) {
          map.delete(id);
          continue;
        }
        if (rec.email === email) out.push(strip(rec));
      }
      return out;
    },
    async deleteOthers(email, keepId) {
      let count = 0;
      for (const [id, rec] of map) {
        if (rec.email === email && id !== keepId) {
          map.delete(id);
          count += 1;
        }
      }
      return count;
    },
    async deleteByIdForEmail(email, id) {
      const rec = map.get(id);
      if (rec && rec.email === email) {
        map.delete(id);
        return true;
      }
      return false;
    },
  };
}

export function createMemoryCredentialStore(key?: Buffer): CredentialStore {
  const map = new Map<string, { value: string; expiresAt: number }>();
  return {
    async set(email, credential, ttlMs) {
      const value = key ? encryptJson(key, credential) : JSON.stringify(credential);
      map.set(email, { value, expiresAt: Date.now() + ttlMs });
    },
    async get(email) {
      const hit = map.get(email);
      if (!hit) return null;
      if (hit.expiresAt <= Date.now()) {
        map.delete(email);
        return null;
      }
      const parsed = key ? decryptJson<StoredCredential>(key, hit.value) : (JSON.parse(hit.value) as StoredCredential);
      return parsed && typeof parsed.password === 'string' ? parsed : null;
    },
    async touch(email, ttlMs) {
      const hit = map.get(email);
      if (hit) hit.expiresAt = Date.now() + ttlMs;
    },
    async delete(email) {
      map.delete(email);
    },
  };
}

export function createMemorySettingsStore(): SettingsStore {
  const map = new Map<string, UserSettings>();
  return {
    async get(email) {
      return map.get(email) ?? null;
    },
    async set(email, settings) {
      map.set(email, settings);
    },
  };
}

export function createMemoryKeyStore(): KeyStore {
  const own = new Map<string, PgpOwnKey>();
  const contacts = new Map<string, Map<string, PgpContactKey>>();
  return {
    async getOwn(email) {
      return own.get(email) ?? null;
    },
    async setOwn(email, key) {
      own.set(email, key);
    },
    async deleteOwn(email) {
      own.delete(email);
    },
    async listContacts(email) {
      return [...(contacts.get(email)?.values() ?? [])].sort((a, b) => b.addedAt - a.addedAt);
    },
    async putContact(email, key) {
      let m = contacts.get(email);
      if (!m) {
        m = new Map();
        contacts.set(email, m);
      }
      m.set(key.fingerprint, key);
    },
    async deleteContact(email, fingerprint) {
      return contacts.get(email)?.delete(fingerprint) ?? false;
    },
  };
}

export function createMemoryUploadStore(): UploadStore {
  const map = new Map<string, { email: string; upload: StoredUpload }>();
  return {
    put(email, upload) {
      const now = Date.now();
      for (const [key, value] of map) if (value.upload.expiresAt <= now) map.delete(key);
      map.set(upload.id, { email, upload });
    },
    get(email, id) {
      const hit = map.get(id);
      if (!hit) return null;
      if (hit.upload.expiresAt <= Date.now()) {
        map.delete(id);
        return null;
      }
      return hit.email === email ? hit.upload : null;
    },
    delete(email, id) {
      const hit = map.get(id);
      if (hit && hit.email === email) map.delete(id);
    },
  };
}

export function createMemoryMediaStore(): MediaStore {
  const map = new Map<string, MediaEntry>();
  return {
    put(token, entry, ttlMs) {
      prune(map, Date.now());
      map.set(token, { ...entry, expiresAt: Date.now() + ttlMs });
    },
    get(token, email) {
      const hit = map.get(token);
      if (!hit) return null;
      if (hit.expiresAt <= Date.now()) {
        map.delete(token);
        return null;
      }
      return hit.email === email ? hit : null;
    },
  };
}

export function createMemoryRateLimiter(): RateLimiter {
  const map = new Map<string, number[]>();
  const recent = (key: string, windowMs: number, now: number): number[] => {
    const list = (map.get(key) ?? []).filter((t) => t > now - windowMs);
    if (list.length === 0) map.delete(key);
    else map.set(key, list);
    return list;
  };
  return {
    retryAfterSeconds(key, limit, windowMs) {
      const now = Date.now();
      const list = recent(key, windowMs, now);
      if (list.length < limit) return 0;
      const oldest = list[0] ?? now;
      return Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    },
    recordFailure(key, windowMs) {
      const now = Date.now();
      const list = recent(key, windowMs, now);
      list.push(now);
      map.set(key, list);
      if (map.size > 5000) {
        // Bellek sızıntısını önle: en eski anahtarları at.
        const first = map.keys().next().value;
        if (first !== undefined) map.delete(first);
      }
    },
    reset(key) {
      map.delete(key);
    },
  };
}

export function createMemoryStores(opts: { credKey?: Buffer } = {}): Stores {
  return {
    sessions: createMemorySessionStore(),
    credentials: createMemoryCredentialStore(opts.credKey),
    settings: createMemorySettingsStore(),
    keys: createMemoryKeyStore(),
    uploads: createMemoryUploadStore(),
    media: createMemoryMediaStore(),
    rateLimit: createMemoryRateLimiter(),
    async close() {},
  };
}
