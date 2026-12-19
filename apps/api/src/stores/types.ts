import type { MailServerSettings, PgpContactKey, PgpOwnKey, SessionRecord, UserSettings } from '@heximes/shared';

/** Şifreli saklanan hesap sırrı: şifre ve (varsa) kullanıcının girdiği sunucu ayarları. */
export interface StoredCredential {
  password: string;
  server?: MailServerSettings;
}

export interface StoredUpload {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  content: Uint8Array;
  expiresAt: number;
}

export interface MediaEntry {
  email: string;
  messageId: string;
  mimeType: string;
  content: Uint8Array;
  expiresAt: number;
}

export interface SessionStore {
  create(rec: SessionRecord, ttlMs: number): Promise<void>;
  get(id: string): Promise<SessionRecord | null>;
  touch(id: string, now: number, ttlMs: number): Promise<void>;
  update(id: string, patch: Partial<Pick<SessionRecord, 'mustChangePassword'>>): Promise<void>;
  delete(id: string): Promise<void>;
  listByEmail(email: string): Promise<SessionRecord[]>;
  deleteOthers(email: string, keepId: string): Promise<number>;
  deleteByIdForEmail(email: string, id: string): Promise<boolean>;
}

export interface CredentialStore {
  set(email: string, credential: StoredCredential, ttlMs: number): Promise<void>;
  get(email: string): Promise<StoredCredential | null>;
  touch(email: string, ttlMs: number): Promise<void>;
  delete(email: string): Promise<void>;
}

export interface SettingsStore {
  get(email: string): Promise<UserSettings | null>;
  set(email: string, settings: UserSettings): Promise<void>;
}

/** OpenPGP anahtarları: kullanıcının kendi (kilitli) anahtarı ve kişi açık anahtarları. Süresiz saklanır. */
export interface KeyStore {
  getOwn(email: string): Promise<PgpOwnKey | null>;
  setOwn(email: string, key: PgpOwnKey): Promise<void>;
  deleteOwn(email: string): Promise<void>;
  listContacts(email: string): Promise<PgpContactKey[]>;
  putContact(email: string, key: PgpContactKey): Promise<void>;
  deleteContact(email: string, fingerprint: string): Promise<boolean>;
}

export interface UploadStore {
  put(email: string, upload: StoredUpload): void;
  get(email: string, id: string): StoredUpload | null;
  delete(email: string, id: string): void;
}

export interface MediaStore {
  put(token: string, entry: MediaEntry, ttlMs: number): void;
  get(token: string, email: string): MediaEntry | null;
}

export interface RateLimiter {
  /** 0 = izin var; >0 = beklenecek saniye. */
  retryAfterSeconds(key: string, limit: number, windowMs: number): number;
  recordFailure(key: string, windowMs: number): void;
  reset(key: string): void;
}

export interface Stores {
  sessions: SessionStore;
  credentials: CredentialStore;
  settings: SettingsStore;
  keys: KeyStore;
  uploads: UploadStore;
  media: MediaStore;
  rateLimit: RateLimiter;
  close(): Promise<void>;
}
