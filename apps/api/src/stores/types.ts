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
  /** `oturum:hesap`: görsel yalnız onu isteyen oturumun o hesabına açıktır. */
  owner: string;
  messageId: string;
  mimeType: string;
  content: Uint8Array;
  expiresAt: number;
}

/** Oturum kaydını değiştirir: undefined = değişiklik yok, null = oturumu sil. */
export type SessionMutator = (rec: SessionRecord) => SessionRecord | null | undefined;

export interface SessionStore {
  create(rec: SessionRecord, ttlMs: number): Promise<void>;
  get(id: string): Promise<SessionRecord | null>;
  /** Süreyi uzatır ve (30 sn'den eskiyse) son görülmeyi günceller; hesap listesine dokunmaz. */
  touch(id: string, now: number, ttlMs: number): Promise<void>;
  /** Okuma-değiştirme-yazma tek adımda yapılır; eşzamanlı ekleme/çıkarma hesap kaybettirmez. */
  mutate(id: string, fn: SessionMutator, ttlMs?: number): Promise<SessionRecord | null>;
  delete(id: string): Promise<void>;
  /** Verilen hesabı içeren oturumlar. */
  listByAccount(accountId: string): Promise<SessionRecord[]>;
}

/** Hesap sırları oturum kimliği + e-posta ile saklanır; e-posta tek başına asla anahtar olmaz. */
export interface CredentialStore {
  set(sessionId: string, email: string, credential: StoredCredential, ttlMs: number): Promise<void>;
  get(sessionId: string, email: string): Promise<StoredCredential | null>;
  touch(sessionId: string, email: string, ttlMs: number): Promise<void>;
  delete(sessionId: string, email: string): Promise<void>;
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
  put(sessionId: string, upload: StoredUpload): void;
  get(sessionId: string, id: string): StoredUpload | null;
  delete(sessionId: string, id: string): void;
  /** Oturum anahtarı döndürülünce (hesap ekleme) yüklemeler yeni oturuma taşınır. */
  move(fromSessionId: string, toSessionId: string): void;
  dropSession(sessionId: string): void;
}

export interface MediaStore {
  put(token: string, entry: MediaEntry, ttlMs: number): void;
  get(token: string, owner: string): MediaEntry | null;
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
