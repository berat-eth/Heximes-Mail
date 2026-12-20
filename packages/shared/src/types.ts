// Paylaşılan tipler: API, web ve testler aynı sözleşmeyi kullanır.

/** 'test' yalnız otomatik testlerdeki bellek içi sağlayıcı içindir. */
export type MailProviderKind = 'imap' | 'test';

/** Yıldızlı iletiler gerçek bir klasör değil, bayraklı iletilerin sanal görünümüdür. */
export const STARRED_FOLDER_ID = '__starred__';

export type FolderKind =
  | 'inbox'
  | 'starred'
  | 'label'
  | 'drafts'
  | 'sent'
  | 'archive'
  | 'spam'
  | 'trash'
  | 'custom';

export interface Folder {
  id: string;
  name: string;
  kind: FolderKind;
  group: string;
  unread: number;
  total: number;
}

export interface Address {
  name: string;
  email: string;
}

export interface AttachmentMeta {
  id: string;
  filename: string;
  size: number;
  mimeType: string;
  inline: boolean;
  contentId?: string;
}

export interface MessageSummary {
  id: string;
  folderId: string;
  threadKey: string;
  subject: string;
  from: Address;
  to: Address[];
  date: string;
  preview: string;
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  isDraft?: boolean;
}

export interface MessageDetail extends MessageSummary {
  cc: Address[];
  bcc?: Address[];
  replyTo?: Address[];
  html?: string;
  text?: string;
  attachments: AttachmentMeta[];
}

export interface ConversationSummary {
  id: string;
  folderId: string;
  subject: string;
  messageCount: number;
  unreadCount: number;
  starred: boolean;
  hasAttachments: boolean;
  latestDate: string;
  participants: Address[];
  latest: MessageSummary;
}

export interface ConversationDetail extends ConversationSummary {
  messages: MessageDetail[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface SearchQuery {
  q?: string;
  from?: string;
  subject?: string;
  body?: string;
  text?: string;
  after?: string;
  before?: string;
  hasAttachment?: boolean;
  unread?: boolean;
  folderId?: string;
  cursor?: string | null;
  limit?: number;
}

export interface DraftInput {
  draftId?: string;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  html: string;
  text: string;
  attachmentIds: string[];
  /** Yanıtlanan iletinin RFC Message-ID değeri (başlıkta kullanılır). */
  inReplyTo?: string;
  references?: string[];
  /** Gönderen adı; istemciden alınmaz, sunucu kullanıcının ayarlarından doldurur. */
  fromName?: string;
  /**
   * Uçtan uca şifreli gönderim: tarayıcıda OpenPGP ile şifrelenmiş zırhlı ileti
   * (içinde gövde ve ekleri taşıyan MIME parçası). Varsa html/text/ekler boş olmalıdır;
   * sunucu bunu açamaz, yalnız PGP/MIME (RFC 3156) zarfına koyup gönderir.
   */
  encrypted?: string;
}

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward';

export interface SendInput extends DraftInput {
  mode: ComposeMode;
}

export interface ResolvedAttachment {
  filename: string;
  mimeType: string;
  content: Uint8Array;
}

/** Tek bir posta sunucusu uç noktası. `secure`: true = doğrudan TLS (993/465), false = STARTTLS (143/587). */
export interface ServerEndpoint {
  host: string;
  port: number;
  secure: boolean;
}

/** Kullanıcının giriş ekranında kendi hesabı için girdiği sunucu ayarları. */
export interface MailServerSettings {
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
  /** Sunucu giriş adı e-posta adresinden farklıysa. */
  username?: string;
}

export interface AccountCredentials {
  email: string;
  password: string;
  /** Yoksa sunucu yapılandırmasındaki (.env) varsayılan sunucular kullanılır. */
  server?: MailServerSettings;
}

export interface LoginResult {
  mustChangePassword: boolean;
}

export type ConnectionState = 'connected' | 'reconnecting' | 'offline';

export interface MailEvent {
  type: 'new-mail' | 'flags' | 'connection' | 'sent';
  folderId?: string;
  state?: ConnectionState;
  sendId?: string;
  ok?: boolean;
  error?: string;
}

export interface WatchHandle {
  close(): void;
}

export interface MailProvider {
  readonly kind: MailProviderKind;
  login(email: string, password: string, server?: MailServerSettings): Promise<LoginResult>;
  changePassword?(email: string, current: string, next: string): Promise<void>;
  listFolders(account: AccountCredentials): Promise<Folder[]>;
  listConversations(
    account: AccountCredentials,
    folderId: string,
    opts: { cursor?: string | null; limit: number },
  ): Promise<Page<ConversationSummary>>;
  getConversation(account: AccountCredentials, conversationId: string): Promise<ConversationDetail>;
  getMessage(account: AccountCredentials, messageId: string): Promise<MessageDetail>;
  search(account: AccountCredentials, query: SearchQuery): Promise<Page<ConversationSummary>>;
  setFlags(account: AccountCredentials, ids: string[], patch: { seen?: boolean; starred?: boolean }): Promise<void>;
  move(account: AccountCredentials, ids: string[], folderId: string): Promise<void>;
  archive(account: AccountCredentials, ids: string[]): Promise<void>;
  trash(account: AccountCredentials, ids: string[]): Promise<void>;
  saveDraft(
    account: AccountCredentials,
    draft: DraftInput,
    attachments: ResolvedAttachment[],
  ): Promise<{ id: string }>;
  deleteDraft(account: AccountCredentials, draftId: string): Promise<void>;
  send(
    account: AccountCredentials,
    message: DraftInput,
    attachments: ResolvedAttachment[],
    mode: ComposeMode,
  ): Promise<{ messageId: string }>;
  getAttachment(
    account: AccountCredentials,
    messageId: string,
    attachmentId: string,
  ): Promise<{ filename: string; mimeType: string; content: Uint8Array }>;
  getContacts(account: AccountCredentials, query: string): Promise<Address[]>;
  watch(account: AccountCredentials, listener: (event: MailEvent) => void): Promise<WatchHandle>;
}

// --- Müşteri paneli (CommerceProvider) ---

export interface OrderItem {
  name: string;
  quantity: number;
  price: number;
}

export interface CustomerOrder {
  id: string;
  date: string;
  status: 'hazırlanıyor' | 'kargoda' | 'teslim edildi' | 'iptal';
  total: number;
  items: OrderItem[];
  trackingNo?: string;
  carrier?: string;
}

export interface ShipmentEvent {
  date: string;
  label: string;
  location?: string;
}

export interface CustomerShipment {
  carrier: string;
  trackingNo: string;
  status: string;
  eta?: string;
  events: ShipmentEvent[];
}

export interface CustomerReturn {
  id: string;
  date: string;
  orderId: string;
  status: 'alındı' | 'inceleniyor' | 'onaylandı' | 'reddedildi';
  reason: string;
}

export interface CustomerProfile {
  email: string;
  name: string;
  phone?: string;
  customerSince?: string;
  orders: CustomerOrder[];
  shipment: CustomerShipment | null;
  returns: CustomerReturn[];
}

export interface CommerceProvider {
  getCustomer(email: string): Promise<CustomerProfile | null>;
}

// --- Ayarlar ---

export interface QuickReply {
  id: string;
  title: string;
  body: string;
}

// --- Uçtan uca şifreleme (OpenPGP) ---

/** Kullanıcının kendi anahtar çifti. Özel anahtar tarayıcıda parolayla kilitlenmiş haldedir; sunucu açamaz. */
export interface PgpOwnKey {
  publicKey: string;
  /** Parolayla şifrelenmiş (zırhlı) özel anahtar. */
  privateKey: string;
  fingerprint: string;
  createdAt: number;
}

/** Kullanıcının elle eklediği veya kaydettiği kişi açık anahtarı. */
export interface PgpContactKey {
  fingerprint: string;
  emails: string[];
  publicKey: string;
  addedAt: number;
}

export type PgpKeySource = 'kisi' | 'wkd' | 'keys.openpgp.org';

export interface PgpLookupResult {
  email: string;
  publicKey: string | null;
  fingerprint?: string;
  source?: PgpKeySource;
}

export interface UserSettings {
  /** Gönderilen postalarda "Kimden" alanında görünen ad. Boşsa yalnız adres gider. */
  displayName: string;
  signatureHtml: string;
  quickReplies: QuickReply[];
  notifications: { desktop: boolean };
  /** Hesap rengi: 0..7 arası tam sayı (hesap menüsündeki ve listedeki renkli nokta). */
  accountColor: number;
}

// --- API yanıtları ---

/** Oturumdaki bir posta hesabı. `id` = e-posta adresinin sha256 özetinin ilk 16 hex karakteri. */
export interface SessionAccount {
  id: string;
  email: string;
  mustChangePassword: boolean;
  /** Kullanıcı kendi sunucusunu girdiyse gösterim için sunucu adları. */
  server?: { imap: string; smtp: string };
}

export interface SessionInfo {
  accounts: SessionAccount[];
  csrfToken: string;
  provider: MailProviderKind;
}

/** Bir oturumda en fazla bu kadar hesap bulunabilir. */
export const MAX_ACCOUNTS = 10;

export interface MetaInfo {
  provider: MailProviderKind;
  /** Giriş ekranında kullanıcı kendi IMAP/SMTP sunucusunu girebilir mi? */
  customServers: boolean;
  /** .env ile tanımlı varsayılan sunucular (yoksa null: kullanıcı sunucu girmek zorunda). */
  defaultServer: { imap: ServerEndpoint; smtp: ServerEndpoint } | null;
}

export interface SessionRecord {
  id: string;
  accounts: SessionAccount[];
  csrfToken: string;
  createdAt: number;
  lastSeen: number;
  userAgent: string;
}

export interface SessionListItem {
  id: string;
  device: string;
  createdAt: number;
  lastSeen: number;
  current: boolean;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
