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
    return structuredClone(rest);
  };
  const live = (id: string): (SessionRecord & { expiresAt: number }) | null => {
    const rec = map.get(id);
    if (!rec) return null;
    if (rec.expiresAt <= Date.now()) {
      map.delete(id);
      return null;
    }
    return rec;
  };

  return {
    async create(rec, ttlMs) {
      map.set(rec.id, { ...structuredClone(rec), expiresAt: Date.now() + ttlMs });
    },
    async get(id) {
      const rec = live(id);
      return rec ? strip(rec) : null;
    },
    async touch(id, now, ttlMs) {
      const rec = live(id);
      if (!rec) return;
      rec.expiresAt = now + ttlMs;
      if (now - rec.lastSeen > 30_000) rec.lastSeen = now;
    },
    async mutate(id, fn, ttlMs) {
      const rec = live(id);
      if (!rec) return null;
      const next = fn(strip(rec));
      if (next === undefined) return strip(rec);
      if (next === null) {
        map.delete(id);
        return null;
      }
      map.set(id, { ...structuredClone(next), expiresAt: ttlMs ? Date.now() + ttlMs : rec.expiresAt });
      return structuredClone(next);
    },
    async delete(id) {
      map.delete(id);
    },
    async listByAccount(accountId) {
      const out: SessionRecord[] = [];
      for (const id of [...map.keys()]) {
        const rec = live(id);
        if (rec?.accounts.some((a) => a.id === accountId)) out.push(strip(rec));
      }
      return out;
    },
  };
}

export function createMemoryCredentialStore(key?: Buffer): CredentialStore {
  const map = new Map<string, { value: string; expiresAt: number }>();
  const k = (sid: string, email: string) => `${sid}\u0000${email.trim().toLowerCase()}`;
  return {
    async set(sid, email, credential, ttlMs) {
      const value = key ? encryptJson(key, credential) : JSON.stringify(credential);
      map.set(k(sid, email), { value, expiresAt: Date.now() + ttlMs });
    },
    async get(sid, email) {
      const hit = map.get(k(sid, email));
      if (!hit) return null;
      if (hit.expiresAt <= Date.now()) {
        map.delete(k(sid, email));
        return null;
      }
      const parsed = key ? decryptJson<StoredCredential>(key, hit.value) : (JSON.parse(hit.value) as StoredCredential);
      return parsed && typeof parsed.password === 'string' ? parsed : null;
    },
    async touch(sid, email, ttlMs) {
      const hit = map.get(k(sid, email));
      if (hit) hit.expiresAt = Date.now() + ttlMs;
    },
    async delete(sid, email) {
      map.delete(k(sid, email));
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
  const map = new Map<string, { sessionId: string; upload: StoredUpload }>();
  return {
    put(sessionId, upload) {
      const now = Date.now();
      for (const [key, value] of map) if (value.upload.expiresAt <= now) map.delete(key);
      map.set(upload.id, { sessionId, upload });
    },
    get(sessionId, id) {
      const hit = map.get(id);
      if (!hit) return null;
      if (hit.upload.expiresAt <= Date.now()) {
        map.delete(id);
        return null;
      }
      return hit.sessionId === sessionId ? hit.upload : null;
    },
    delete(sessionId, id) {
      const hit = map.get(id);
      if (hit && hit.sessionId === sessionId) map.delete(id);
    },
    move(from, to) {
      for (const hit of map.values()) if (hit.sessionId === from) hit.sessionId = to;
    },
    dropSession(sessionId) {
      for (const [key, hit] of map) if (hit.sessionId === sessionId) map.delete(key);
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
    get(token, owner) {
      const hit = map.get(token);
      if (!hit) return null;
      if (hit.expiresAt <= Date.now()) {
        map.delete(token);
        return null;
      }
      return hit.owner === owner ? hit : null;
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
