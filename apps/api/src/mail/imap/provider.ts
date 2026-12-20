import nodemailer, { type SendMailOptions } from 'nodemailer';
import MimeNode from 'nodemailer/lib/mime-node/index.js';
import type { FetchMessageObject, ImapFlow, ListResponse, MessageStructureObject } from 'imapflow';
import PostalMime from 'postal-mime';
import {
  LABEL_FOLDERS,
  STARRED_FOLDER_ID,
  base64UrlDecode,
  base64UrlEncode,
  buildConversations,
  counterpartOf,
  decodeConversationId,
  labelForSubject,
  labelOfFolder,
  messageIdFromThreadKey,
  sanitizeFilename,
  subjectFromThreadKey,
  summarizeThread,
  threadKeyFor,
  type AccountCredentials,
  type Address,
  type ComposeMode,
  type ConversationDetail,
  type ConversationSummary,
  type DraftInput,
  type Folder,
  type FolderKind,
  type MailEvent,
  type MailProvider,
  type MessageDetail,
  type MessageSummary,
  type Page,
  type ResolvedAttachment,
  type SearchQuery,
  type WatchHandle,
  type MailServerSettings,
} from '@heximes/shared';
import { connectionKey } from '../../lib/account';
import { randomToken } from '../../lib/crypto';
import { MailError } from '../../lib/errors';
import { resolveCustomEndpoint, trustedTarget, type ConnectTarget } from '../../lib/server-guard';
import { INBOX, ImapConnectionManager } from './manager';

type SpecialKind = 'inbox' | 'sent' | 'drafts' | 'trash' | 'spam' | 'archive';

interface Discovered {
  folders: Folder[];
  byKind: Partial<Record<SpecialKind, string>>;
  pathToId: Map<string, string>;
}

const SPECIAL_KINDS: SpecialKind[] = ['inbox', 'sent', 'drafts', 'trash', 'spam', 'archive'];
const DEFAULT_PATHS: Record<SpecialKind, string> = {
  inbox: 'INBOX',
  sent: 'Sent',
  drafts: 'Drafts',
  trash: 'Trash',
  spam: 'Junk',
  archive: 'Archive',
};
const FETCH_SUMMARY: { uid: true; envelope: true; flags: true; bodyStructure: true; internalDate: true; size: true } = {
  uid: true,
  envelope: true,
  flags: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
};
const FETCH_FULL = { ...FETCH_SUMMARY, source: true as const };

// ---- yardımcılar ----

function classifyMailbox(m: ListResponse): SpecialKind | 'custom' | 'skip' {
  if ([...m.flags].some((f) => f.toLowerCase().includes('noselect'))) return 'skip';
  if (m.path.toUpperCase() === 'INBOX') return 'inbox';
  const su = (m.specialUse ?? '').toLowerCase();
  if (su.includes('sent')) return 'sent';
  if (su.includes('draft')) return 'drafts';
  if (su.includes('trash')) return 'trash';
  if (su.includes('junk') || su.includes('spam')) return 'spam';
  if (su.includes('archive')) return 'archive';
  const name = m.name.toLocaleLowerCase('tr-TR');
  const byName: Record<string, SpecialKind> = {
    sent: 'sent',
    'sent items': 'sent',
    'sent messages': 'sent',
    gönderilen: 'sent',
    gönderilenler: 'sent',
    drafts: 'drafts',
    draft: 'drafts',
    taslak: 'drafts',
    taslaklar: 'drafts',
    trash: 'trash',
    'deleted items': 'trash',
    'deleted messages': 'trash',
    çöp: 'trash',
    'çöp kutusu': 'trash',
    junk: 'spam',
    spam: 'spam',
    'junk e-mail': 'spam',
    istenmeyen: 'spam',
    archive: 'archive',
    arşiv: 'archive',
  };
  return byName[name] ?? 'custom';
}

async function discover(client: ImapFlow): Promise<Discovered> {
  const raw = await client.list({ statusQuery: { messages: true, unseen: true } });
  const byKind: Partial<Record<SpecialKind, string>> = {};
  const custom: { path: string; name: string }[] = [];
  const rawByPath = new Map<string, ListResponse>();

  for (const m of raw) {
    const kind = classifyMailbox(m);
    if (kind === 'skip') continue;
    rawByPath.set(m.path, m);
    if (kind === 'custom') custom.push({ path: m.path, name: m.name });
    else if (!byKind[kind]) byKind[kind] = m.path;
  }

  const countFor = async (path: string): Promise<{ unread: number; total: number }> => {
    const status = rawByPath.get(path)?.status;
    if (status && typeof status.messages === 'number') {
      return { unread: status.unseen ?? 0, total: status.messages };
    }
    try {
      const s = await client.status(path, { messages: true, unseen: true });
      return { unread: s.unseen ?? 0, total: s.messages ?? 0 };
    } catch {
      return { unread: 0, total: 0 };
    }
  };

  const folders: Folder[] = [];
  const pathToId = new Map<string, string>();

  const addSpecial = async (kind: SpecialKind, name: string, group: string): Promise<void> => {
    const path = byKind[kind];
    if (!path) return;
    const counts = await countFor(path);
    folders.push({ id: kind, name, kind: kind as FolderKind, group, unread: counts.unread, total: counts.total });
    pathToId.set(path, kind);
  };

  await addSpecial('inbox', 'Gelen', 'Posta');
  folders.push({ id: STARRED_FOLDER_ID, name: 'Yıldızlı', kind: 'starred', group: 'Posta', unread: 0, total: 0 });
  await addSpecial('drafts', 'Taslak', 'Posta');
  await addSpecial('sent', 'Gönderilen', 'Posta');
  await addSpecial('archive', 'Arşiv', 'Diğer');
  await addSpecial('spam', 'Spam', 'Diğer');
  await addSpecial('trash', 'Çöp', 'Diğer');

  custom.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  for (const c of custom) {
    const counts = await countFor(c.path);
    folders.push({ id: c.path, name: c.name, kind: 'custom', group: 'Klasörlerim', unread: counts.unread, total: counts.total });
    pathToId.set(c.path, c.path);
  }

  return { folders, byKind, pathToId };
}

function idForPath(d: Discovered, path: string): string {
  return d.pathToId.get(path) ?? path;
}

function pathForFolderId(d: Discovered, folderId: string): string | null {
  if (folderId === STARRED_FOLDER_ID || labelOfFolder(folderId)) return null;
  if (folderId === 'inbox') return d.byKind.inbox ?? INBOX;
  if ((SPECIAL_KINDS as string[]).includes(folderId)) return d.byKind[folderId as SpecialKind] ?? null;
  return folderId;
}

async function ensureSpecial(client: ImapFlow, kind: SpecialKind): Promise<string> {
  const d = await discover(client);
  const existing = d.byKind[kind];
  if (existing) return existing;
  const target = DEFAULT_PATHS[kind];
  await client.mailboxCreate(target).catch(() => {});
  const again = await discover(client);
  return again.byKind[kind] ?? target;
}

function encodeMessageId(folderPath: string, uidValidity: string, uid: number): string {
  return `${base64UrlEncode(folderPath)}.${uidValidity}.${uid}`;
}

function decodeMessageId(id: string): { folderPath: string; uidValidity: string; uid: number } | null {
  const parts = id.split('.');
  if (parts.length !== 3) return null;
  const uid = Number(parts[2]);
  if (!Number.isInteger(uid) || uid <= 0) return null;
  try {
    return { folderPath: base64UrlDecode(parts[0]!), uidValidity: parts[1]!, uid };
  } catch {
    return null;
  }
}

function uidValidityOf(client: ImapFlow): string {
  return client.mailbox ? String(client.mailbox.uidValidity) : '';
}

function checkValidity(client: ImapFlow, expected: string): void {
  const actual = uidValidityOf(client);
  if (expected && actual && actual !== expected) {
    throw new MailError('STALE', 'Posta kutusu sunucuda yenilendi. Lütfen listeyi yenileyip tekrar deneyin.', 409);
  }
}

function structureHasAttachment(node?: MessageStructureObject): boolean {
  if (!node) return false;
  if (node.childNodes && node.childNodes.length > 0) return node.childNodes.some(structureHasAttachment);
  const disp = (node.disposition ?? '').toLowerCase();
  if (disp === 'attachment') return true;
  return Boolean(node.dispositionParameters?.filename ?? node.parameters?.name);
}

function toAddress(name?: string, email?: string): Address {
  const cleanEmail = (email ?? '').trim();
  const cleanName = (name ?? '').trim();
  return { name: cleanName || cleanEmail || 'Bilinmeyen', email: cleanEmail || 'bilinmeyen@gecersiz' };
}

function envelopeAddresses(list?: { name?: string; address?: string }[]): Address[] {
  return (list ?? []).map((a) => toAddress(a.name, a.address));
}

function parsedAddresses(list?: import('postal-mime').Address[]): Address[] {
  const out: Address[] = [];
  for (const a of list ?? []) {
    if (a.group) {
      for (const m of a.group) out.push(toAddress(m.name, m.address));
    } else {
      out.push(toAddress(a.name, a.address));
    }
  }
  return out;
}

function dateToIso(value: Date | string | undefined, fallback: string): string {
  if (!value) return fallback;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
}

function splitReferences(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const ids = value.match(/<[^>]+>/g) ?? value.split(/\s+/).filter(Boolean);
  return ids.length > 0 ? ids : undefined;
}

async function parseSource(source: Buffer) {
  const parser = new PostalMime();
  return parser.parse(source);
}

type ParsedMail = Awaited<ReturnType<typeof parseSource>>;

function attachmentsOf(parsed: ParsedMail) {
  return parsed.attachments.map((a, i) => {
    const content = typeof a.content === 'string' ? Buffer.from(a.content, 'utf8') : Buffer.from(a.content as Uint8Array);
    return {
      id: `att-${i}`,
      filename: sanitizeFilename(a.filename || `ek-${i + 1}`, `ek-${i + 1}`),
      mimeType: a.mimeType || 'application/octet-stream',
      size: content.length,
      inline: a.disposition === 'inline' || a.related === true || Boolean(a.contentId),
      contentId: a.contentId ? a.contentId.replace(/^<|>$/g, '') : undefined,
      content,
    };
  });
}

function summaryFromFetch(
  f: FetchMessageObject,
  folderId: string,
  folderPath: string,
  validity: string,
  isDraft: boolean,
  own: string,
): MessageSummary {
  const env = f.envelope;
  const flags = f.flags ?? new Set<string>();
  const subject = env?.subject ?? '';
  const messageId = env?.messageId || undefined;
  const from = env?.from?.[0] ? toAddress(env.from[0].name, env.from[0].address) : toAddress(undefined, undefined);
  const to = envelopeAddresses(env?.to);
  return {
    id: encodeMessageId(folderPath, validity, f.uid),
    folderId,
    threadKey: threadKeyFor(subject, messageId, String(f.uid), counterpartOf(own, from, to)),
    subject,
    from,
    to,
    date: dateToIso(env?.date ?? f.internalDate, new Date().toISOString()),
    preview: '',
    unread: !flags.has('\\Seen') && !isDraft,
    starred: flags.has('\\Flagged'),
    hasAttachments: structureHasAttachment(f.bodyStructure),
    messageId,
    inReplyTo: env?.inReplyTo || undefined,
    isDraft: isDraft || undefined,
  };
}

function detailFromFetch(
  f: FetchMessageObject,
  parsed: ParsedMail,
  folderId: string,
  folderPath: string,
  validity: string,
  isDraft: boolean,
  own: string,
): MessageDetail {
  const env = f.envelope;
  const flags = f.flags ?? new Set<string>();
  const messageId = parsed.messageId || env?.messageId || undefined;
  const subject = parsed.subject || env?.subject || '';
  const fromList = parsed.from ? parsedAddresses([parsed.from]) : [];
  const from = fromList[0] ?? (env?.from?.[0] ? toAddress(env.from[0].name, env.from[0].address) : toAddress(undefined, undefined));
  const toList = parsedAddresses(parsed.to);
  const to = toList.length > 0 ? toList : envelopeAddresses(env?.to);
  const ccList = parsedAddresses(parsed.cc);
  const bccList = parsedAddresses(parsed.bcc);
  const replyToList = parsedAddresses(parsed.replyTo);
  const date = dateToIso(parsed.date ?? env?.date ?? f.internalDate, new Date().toISOString());
  const attachments = attachmentsOf(parsed);
  const text = parsed.text ?? '';
  const html = parsed.html || undefined;
  return {
    id: encodeMessageId(folderPath, validity, f.uid),
    folderId,
    threadKey: threadKeyFor(subject, messageId, String(f.uid), counterpartOf(own, from, to)),
    subject,
    from,
    to,
    cc: ccList.length > 0 ? ccList : envelopeAddresses(env?.cc),
    bcc: bccList.length > 0 ? bccList : undefined,
    replyTo: replyToList.length > 0 ? replyToList : undefined,
    date,
    preview: (text || stripHtml(html ?? '')).replace(/\s+/g, ' ').trim().slice(0, 180),
    unread: !flags.has('\\Seen') && !isDraft,
    starred: flags.has('\\Flagged'),
    hasAttachments: attachments.length > 0,
    messageId,
    inReplyTo: parsed.inReplyTo || env?.inReplyTo || undefined,
    references: splitReferences(parsed.references),
    html,
    text,
    attachments: attachments.map(({ content: _content, ...meta }) => meta),
    isDraft: isDraft || undefined,
  };
}

/** RFC 3156 PGP/MIME: multipart/encrypted zarfı (görünür başlıklar + şifreli parça). Bcc başlığa yazılmaz. */
export async function buildEncryptedRaw(mail: SendMailOptions, armored: string): Promise<Buffer> {
  const root = new MimeNode('multipart/encrypted; protocol="application/pgp-encrypted"');
  const set = (key: string, value: unknown) => {
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0) || value === '') return;
    root.setHeader(key, value as string);
  };
  set('From', mail.from);
  set('To', mail.to);
  set('Cc', mail.cc);
  set('Subject', mail.subject);
  set('Message-ID', mail.messageId);
  set('In-Reply-To', mail.inReplyTo);
  set('References', mail.references);
  const version = root.createChild('application/pgp-encrypted');
  version.setHeader('Content-Description', 'PGP/MIME version identification');
  version.setHeader('Content-Transfer-Encoding', '7bit');
  version.setContent('Version: 1\r\n');
  const body = root.createChild('application/octet-stream; name="encrypted.asc"');
  body.setHeader('Content-Description', 'OpenPGP encrypted message');
  body.setHeader('Content-Disposition', 'inline; filename="encrypted.asc"');
  body.setHeader('Content-Transfer-Encoding', '7bit');
  body.setContent(armored.replace(/\r\n/g, '\n'));
  return root.build();
}

async function buildRaw(mail: SendMailOptions): Promise<Buffer> {
  // Akış taşıyıcısı: MIME iletisini SMTP'ye bağlanmadan ham bayt olarak üretir (Sent/Taslak APPEND için).
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' } as never);
  const info = await transport.sendMail(mail);
  const msg = (info as unknown as { message?: Buffer | string }).message;
  if (msg === undefined) throw new Error('Ham ileti üretilemedi');
  return Buffer.isBuffer(msg) ? msg : Buffer.from(String(msg), 'utf8');
}

function mailAddresses(list: Address[]): { name: string; address: string }[] {
  return list.map((a) => ({ name: a.name, address: a.email }));
}

/** "Kimden" başlığı: ad ayarlıysa "Ad <adres>", değilse yalnız adres. */
/** Message-ID gönderenin alan adını taşır; uydurma alan adı spam puanını yükseltir. */
function mailDomain(account: AccountCredentials): string {
  return account.email.split('@')[1] ?? 'localhost';
}

function fromHeader(account: AccountCredentials, name?: string): SendMailOptions['from'] {
  const n = (name ?? '').trim();
  return n ? { name: n, address: account.email } : account.email;
}

function escapeSearch(value: string): string {
  return value.replace(/"/g, '\\"');
}

/**
 * Sunucu aramasında güvenle kullanılabilecek en uzun kelime: yalnız ASCII harf/rakam ve "i" içermeyen
 * (Türkçe küçük harf dönüşümünde I/İ/ı/i karışır). Uygun kelime yoksa null.
 */
export function safeSearchToken(normalizedSubject: string): string | null {
  const words = normalizedSubject.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !w.includes('i'));
  if (words.length === 0) return null;
  return words.reduce((a, b) => (b.length > a.length ? b : a));
}

async function recentUids(client: ImapFlow, count: number): Promise<number[]> {
  const exists = client.mailbox ? client.mailbox.exists : 0;
  if (!exists) return [];
  const from = Math.max(1, exists - count + 1);
  const res = await client.search({ seq: `${from}:*` }, { uid: true });
  return res || [];
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export interface ImapProviderOptions {
  imap: { host: string; port: number; secure: boolean };
  smtp: { host: string; port: number; secure: boolean };
  manager?: ImapConnectionManager;
}

export class ImapMailProvider implements MailProvider {
  readonly kind = 'imap' as const;
  private readonly manager: ImapConnectionManager;
  private readonly contactCache = new Map<string, { at: number; list: Address[] }>();

  constructor(private readonly opts: ImapProviderOptions) {
    this.manager =
      opts.manager ??
      new ImapConnectionManager({
        host: opts.imap.host,
        port: opts.imap.port,
        secure: opts.imap.secure,
      });
  }

  close(): Promise<void> {
    return this.manager.close();
  }

  // ---- giriş ----
  async login(email: string, password: string, server?: MailServerSettings): Promise<{ mustChangePassword: boolean }> {
    // Parola doğrulaması gerçek IMAP oturumu açılarak yapılır; hata ayrıntısı istemciye verilmez.
    const conn = new ImapConnectionManager({
      host: this.opts.imap.host,
      port: this.opts.imap.port,
      secure: this.opts.imap.secure,
      idleCloseMs: 1,
    });
    try {
      await conn.withClient({ email, password, server }, async (client) => {
        await client.mailboxOpen(INBOX, { readOnly: true });
      });
    } catch (err) {
      const e = err instanceof MailError ? err : null;
      if (e && (e.code === 'BAD_SERVER' || e.code === 'NO_SERVER')) throw e;
      if (server && e?.code === 'NO_CONNECTION') {
        throw new MailError(
          'NO_CONNECTION',
          `Gelen posta sunucusuna (${server.imap.host}:${server.imap.port}) bağlanılamadı. Adresi, portu ve güvenlik türünü kontrol edin.`,
          502,
        );
      }
      throw new MailError('AUTH', 'E-posta veya şifre hatalı.', 401);
    } finally {
      await conn.close();
    }
    // Kullanıcı kendi sunucusunu girdiyse SMTP de girişte doğrulanır; hata gönderimde değil burada görünür.
    if (server) await this.verifySmtp({ email, password, server });
    return { mustChangePassword: false };
  }

  private async smtpTarget(account: AccountCredentials): Promise<ConnectTarget> {
    if (account.server) return resolveCustomEndpoint(account.server.smtp, 'smtp');
    if (!this.opts.smtp.host) {
      throw new MailError('NO_SERVER', 'Giden posta sunucusu tanımlı değil. Lütfen yeniden giriş yapıp sunucu ayarlarını girin.', 400);
    }
    return trustedTarget(this.opts.smtp);
  }

  private async createSmtpTransport(account: AccountCredentials) {
    const target = await this.smtpTarget(account);
    return nodemailer.createTransport({
      host: target.host,
      port: target.port,
      secure: target.secure,
      requireTLS: target.requireTLS,
      ...(target.servername ? { tls: { servername: target.servername } } : {}),
      auth: { user: account.server?.username || account.email, pass: account.password },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
  }

  private async verifySmtp(account: AccountCredentials & { server: MailServerSettings }): Promise<void> {
    const transport = await this.createSmtpTransport(account);
    try {
      await transport.verify();
    } catch (err) {
      const code = String((err as { code?: string; responseCode?: number } | null)?.code ?? '');
      const { host, port } = account.server.smtp;
      if (code === 'EAUTH') {
        throw new MailError('SMTP_AUTH', `Giden posta sunucusu (${host}) şifreyi kabul etmedi. Gerekirse uygulama şifresi kullanın.`, 401);
      }
      throw new MailError(
        'SMTP_CONNECTION',
        `Giden posta sunucusuna (${host}:${port}) bağlanılamadı. Adresi, portu ve güvenlik türünü kontrol edin.`,
        502,
      );
    } finally {
      transport.close();
    }
  }

  // ---- klasörler ----
  async listFolders(account: AccountCredentials): Promise<Folder[]> {
    const { folders, byKind } = await this.manager.withClient(account, (client) => discover(client));
    if (!folders.some((f) => f.id === 'inbox')) return folders;
    // Etiket sayımı yalnız burada yapılır (discover iç çağrılarda çok kullanılır); hata klasörleri düşürmez.
    const unread: Record<string, number> = {};
    try {
      await this.manager.withMailbox(account, byKind.inbox ?? INBOX, true, async (client) => {
        if (!client.mailbox) return;
        const uids = (await client.search({ seen: false }, { uid: true })) || [];
        if (uids.length === 0) return;
        for (const f of await client.fetchAll(uids.slice(-300), { uid: true, envelope: true }, { uid: true })) {
          const l = labelForSubject(f.envelope?.subject ?? '');
          if (l) unread[l] = (unread[l] ?? 0) + 1;
        }
      });
    } catch {
      // Sayım başarısızsa etiketler 0 okunmamışla görünür.
    }
    const labels: Folder[] = LABEL_FOLDERS.map((f) => ({
      id: f.id, name: f.name, kind: 'label', group: 'Etiketler', unread: unread[f.label] ?? 0, total: 0,
    }));
    const at = folders.reduce((n, f, i) => (f.group === 'Posta' ? i + 1 : n), 0);
    return [...folders.slice(0, at), ...labels, ...folders.slice(at)];
  }

  private async newestSummaries(
    account: AccountCredentials,
    path: string,
    folderId: string,
    upperUid: number | null,
    limit: number,
    isDraft: boolean,
  ): Promise<{ items: MessageSummary[]; nextCursor: string | null }> {
    return this.manager.withMailbox(account, path, true, async (client) => {
      const mb = client.mailbox;
      if (!mb) return { items: [], nextCursor: null };
      const validity = uidValidityOf(client);
      const upper = upperUid ?? Number(mb.uidNext) - 1;
      if (!Number.isFinite(upper) || upper < 1) return { items: [], nextCursor: null };
      // UID'ler arasında silinen iletilerden kalan boşluklar olur; aralık yerine var olan UID'ler sayfalanır.
      const uids = ((await client.search({ all: true }, { uid: true })) || []).filter((u) => u <= upper).sort((a, b) => a - b);
      const page = uids.slice(-limit);
      if (page.length === 0) return { items: [], nextCursor: null };
      const fetched = await client.fetchAll(page, FETCH_SUMMARY, { uid: true });
      const items = fetched
        .map((f) => summaryFromFetch(f, folderId, path, validity, isDraft, account.email));
      return { items, nextCursor: uids.length > page.length ? String(page[0]! - 1) : null };
    });
  }

  async listConversations(
    account: AccountCredentials,
    folderId: string,
    opts: { cursor?: string | null; limit: number },
  ): Promise<Page<ConversationSummary>> {
    const limit = Math.min(Math.max(opts.limit, 1), 100);

    if (folderId === 'drafts') {
      const next = await this.newestSummaries(account, await this.ensureDraftsPath(account), 'drafts', opts.cursor ? Number(opts.cursor) : null, limit, true);
      return { items: buildConversations(next.items), nextCursor: next.nextCursor };
    }

    if (folderId === STARRED_FOLDER_ID) {
      const offset = opts.cursor ? Math.max(0, Number.parseInt(opts.cursor, 10) || 0) : 0;
      const d = await this.manager.withClient(account, (client) => discover(client));
      const summaries: MessageSummary[] = [];
      for (const path of Object.values(d.byKind)) {
        if (!path) continue;
        const folderIdForPath = idForPath(d, path);
        const rows = await this.manager.withMailbox(account, path, true, async (client) => {
          if (!client.mailbox) return [];
          const uids = await client.search({ flagged: true }, { uid: true });
          if (!uids || uids.length === 0) return [];
          const recent = uids.slice(-100);
          const validity = uidValidityOf(client);
          const fetched = await client.fetchAll(recent, FETCH_SUMMARY, { uid: true });
          return fetched.map((f) => summaryFromFetch(f, folderIdForPath, path, validity, folderIdForPath === 'drafts', account.email));
        });
        summaries.push(...rows);
      }
      const all = buildConversations(summaries);
      return { items: all.slice(offset, offset + limit), nextCursor: offset + limit < all.length ? String(offset + limit) : null };
    }

    const labelWanted = labelOfFolder(folderId);
    if (labelWanted) {
      const offset = opts.cursor ? Math.max(0, Number.parseInt(opts.cursor, 10) || 0) : 0;
      const d = await this.manager.withClient(account, (client) => discover(client));
      const path = d.byKind.inbox ?? INBOX;
      const rows = await this.manager.withMailbox(account, path, true, async (client) => {
        if (!client.mailbox) return [] as MessageSummary[];
        const recent = await recentUids(client, 1000);
        if (recent.length === 0) return [] as MessageSummary[];
        const hit: number[] = [];
        for (const batch of chunk(recent, 200)) {
          for (const e of await client.fetchAll(batch, { uid: true, envelope: true }, { uid: true })) {
            if (labelForSubject(e.envelope?.subject ?? '') === labelWanted) hit.push(e.uid);
          }
        }
        if (hit.length === 0) return [] as MessageSummary[];
        const validity = uidValidityOf(client);
        const out: MessageSummary[] = [];
        for (const batch of chunk(hit, 200)) {
          const fetched = await client.fetchAll(batch, FETCH_SUMMARY, { uid: true });
          out.push(...fetched.map((f) => summaryFromFetch(f, 'inbox', path, validity, false, account.email)));
        }
        return out;
      });
      const all = buildConversations(rows);
      return { items: all.slice(offset, offset + limit), nextCursor: offset + limit < all.length ? String(offset + limit) : null };
    }

    const d = await this.manager.withClient(account, (client) => discover(client));
    if ((SPECIAL_KINDS as string[]).includes(folderId) && !d.byKind[folderId as SpecialKind] && folderId !== 'inbox') {
      return { items: [], nextCursor: null };
    }
    const path = pathForFolderId(d, folderId);
    if (!path) throw new MailError('NOT_FOUND', 'Klasör bulunamadı.', 404);
    const upper = opts.cursor ? Number.parseInt(opts.cursor, 10) : null;
    const next = await this.newestSummaries(account, path, idForPath(d, path), Number.isFinite(upper) ? upper : null, limit, false);
    const conversations = buildConversations(next.items);
    return { items: conversations, nextCursor: next.nextCursor };
  }

  private async ensureDraftsPath(account: AccountCredentials): Promise<string> {
    return this.manager.withClient(account, (client) => ensureSpecial(client, 'drafts'));
  }

  // ---- konuşma / ileti ----
  private async fetchSourceDetail(
    client: ImapFlow,
    uid: number,
    folderPath: string,
    folderId: string,
    isDraft: boolean,
    own: string,
  ): Promise<MessageDetail | null> {
    const f = await client.fetchOne(String(uid), FETCH_FULL, { uid: true });
    if (!f || !f.source) return null;
    const parsed = await parseSource(f.source);
    return detailFromFetch(f, parsed, folderId, folderPath, uidValidityOf(client), isDraft, own);
  }

  async getConversation(account: AccountCredentials, conversationId: string): Promise<ConversationDetail> {
    const decoded = decodeConversationId(conversationId);
    if (!decoded) throw new MailError('NOT_FOUND', 'Konuşma bulunamadı.', 404);
    const { folderId, threadKey } = decoded;
    const d = await this.manager.withClient(account, (client) => discover(client));
    const sourcePath = pathForFolderId(d, folderId);
    if (!sourcePath) throw new MailError('NOT_FOUND', 'Konuşma bulunamadı.', 404);

    const restricted = folderId === 'drafts' || folderId === 'trash' || folderId === 'spam';
    const paths = restricted
      ? [sourcePath]
      : [...new Set([sourcePath, d.byKind.sent, d.byKind.archive, d.byKind.inbox].filter((p): p is string => Boolean(p)))];

    const subjectBase = subjectFromThreadKey(threadKey);
    const wantedMessageId = messageIdFromThreadKey(threadKey);
    const found: MessageDetail[] = [];

    for (const path of paths) {
      if (found.length >= 30) break;
      const folderIdForPath = idForPath(d, path);
      try {
        const rows = await this.manager.withMailbox(account, path, true, async (client) => {
          if (!client.mailbox) return [] as MessageDetail[];
          // Konu anahtarı Türkçe küçük harfe çevrilmiş ve boşlukları sadeleştirilmiş haldedir; sunucuda
          // birebir aranırsa "I"→"ı", çift boşluk, ASCII dışı harfler yüzünden eşleşmez. Bu yüzden konudaki
          // güvenli (ASCII) bir kelimeyle geniş aranır, kesin eşleşme zarf konusundan anahtar üretilerek yapılır.
          let candidates: number[] = [];
          if (subjectBase !== null) {
            const token = safeSearchToken(subjectBase);
            const hits = token ? await client.search({ subject: escapeSearch(token) }, { uid: true }) : false;
            candidates = hits && hits.length > 0 ? hits : await recentUids(client, 400);
          } else if (wantedMessageId) {
            const hits = await client.search({ header: { 'Message-ID': escapeSearch(wantedMessageId) } }, { uid: true });
            candidates = hits && hits.length > 0 ? hits : await recentUids(client, 400);
          }
          if (candidates.length === 0) return [] as MessageDetail[];
          const matching: number[] = [];
          for (const batch of chunk(candidates.slice(-600), 200)) {
            const envs = await client.fetchAll(batch, { uid: true, envelope: true }, { uid: true });
            for (const e of envs) {
              const subject = e.envelope?.subject ?? '';
              const sender = e.envelope?.from?.[0];
              const party = counterpartOf(account.email, toAddress(sender?.name, sender?.address), envelopeAddresses(e.envelope?.to));
              // Listeyle aynı anahtar formülü (yedek: UID) — kesin eşleşme.
              if (threadKeyFor(subject, e.envelope?.messageId, String(e.uid), party) === threadKey) matching.push(e.uid);
            }
          }
          const out: MessageDetail[] = [];
          for (const uid of matching.sort((a, b) => a - b).slice(-30)) {
            if (found.length + out.length >= 30) break;
            const detail = await this.fetchSourceDetail(client, uid, path, folderIdForPath, folderIdForPath === 'drafts', account.email);
            if (!detail) continue;
            out.push(detail);
          }
          return out;
        });
        found.push(...rows);
      } catch {
        // Bir klasörde arama yapılamazsa diğer klasörlerle devam et.
      }
    }

    if (found.length === 0) throw new MailError('NOT_FOUND', 'Konuşma bulunamadı.', 404);
    const byDate = [...found].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const summary = summarizeThread(byDate, threadKey);
    return { ...summary, id: conversationId, folderId, messages: byDate };
  }

  async getMessage(account: AccountCredentials, messageId: string): Promise<MessageDetail> {
    const decoded = decodeMessageId(messageId);
    if (!decoded) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
    const d = await this.manager.withClient(account, (client) => discover(client));
    const folderId = idForPath(d, decoded.folderPath);
    const detail = await this.manager.withMailbox(account, decoded.folderPath, true, async (client) => {
      checkValidity(client, decoded.uidValidity);
      return this.fetchSourceDetail(client, decoded.uid, decoded.folderPath, folderId, folderId === 'drafts', account.email);
    });
    if (!detail) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
    return detail;
  }

  // ---- arama ----
  async search(account: AccountCredentials, query: SearchQuery): Promise<Page<ConversationSummary>> {
    const limit = Math.min(Math.max(query.limit ?? 30, 1), 100);
    const d = await this.manager.withClient(account, (client) => discover(client));
    let paths: string[];
    if (query.folderId && query.folderId !== 'all') {
      const p = pathForFolderId(d, query.folderId);
      if (!p) return { items: [], nextCursor: null };
      paths = [p];
    } else {
      paths = [d.byKind.inbox ?? INBOX, d.byKind.sent, d.byKind.archive].filter((p): p is string => Boolean(p));
    }

    const searchObj: Record<string, unknown> = {};
    if (query.from) searchObj.from = escapeSearch(query.from);
    if (query.subject) searchObj.subject = escapeSearch(query.subject);
    if (query.body) searchObj.body = escapeSearch(query.body);
    if (query.q) {
      const q = escapeSearch(query.q);
      searchObj.or = [{ subject: q }, { from: q }, { body: q }, { to: q }];
    }
    if (query.after) {
      const dt = new Date(`${query.after}T00:00:00`);
      if (!Number.isNaN(dt.getTime())) searchObj.since = dt;
    }
    if (query.before) {
      const dt = new Date(`${query.before}T23:59:59`);
      if (!Number.isNaN(dt.getTime())) searchObj.before = dt;
    }
    if (query.unread) searchObj.seen = false;

    const summaries: MessageSummary[] = [];
    for (const path of paths) {
      const folderId = idForPath(d, path);
      try {
        const rows = await this.manager.withMailbox(account, path, true, async (client) => {
          if (!client.mailbox) return [] as MessageSummary[];
          const uids = await client.search(searchObj, { uid: true });
          if (!uids || uids.length === 0) return [] as MessageSummary[];
          const recent = uids.slice(-200);
          const validity = uidValidityOf(client);
          const fetched = await client.fetchAll(recent, FETCH_SUMMARY, { uid: true });
          return fetched
            .map((f) => summaryFromFetch(f, folderId, path, validity, folderId === 'drafts', account.email))
            .filter((s) => !query.hasAttachment || s.hasAttachments);
        });
        summaries.push(...rows);
      } catch {
        // Arama bir klasörde başarısız olsa da diğerleri döner.
      }
    }
    const conversations = buildConversations(summaries);
    const offset = query.cursor ? Math.max(0, Number.parseInt(query.cursor, 10) || 0) : 0;
    return { items: conversations.slice(offset, offset + limit), nextCursor: offset + limit < conversations.length ? String(offset + limit) : null };
  }

  // ---- değiştirme ----
  private groupByFolder(ids: string[]): Map<string, { uidValidity: string; uids: number[] }> {
    const groups = new Map<string, { uidValidity: string; uids: number[] }>();
    for (const id of ids) {
      const decoded = decodeMessageId(id);
      if (!decoded) continue;
      let g = groups.get(decoded.folderPath);
      if (!g) {
        g = { uidValidity: decoded.uidValidity, uids: [] };
        groups.set(decoded.folderPath, g);
      }
      g.uids.push(decoded.uid);
    }
    return groups;
  }

  async setFlags(account: AccountCredentials, ids: string[], patch: { seen?: boolean; starred?: boolean }): Promise<void> {
    const groups = this.groupByFolder(ids);
    if (groups.size === 0) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
    for (const [path, g] of groups) {
      await this.manager.withMailbox(account, path, false, async (client) => {
        checkValidity(client, g.uidValidity);
        if (typeof patch.seen === 'boolean') {
          if (patch.seen) await client.messageFlagsAdd(g.uids, ['\\Seen'], { uid: true });
          else await client.messageFlagsRemove(g.uids, ['\\Seen'], { uid: true });
        }
        if (typeof patch.starred === 'boolean') {
          if (patch.starred) await client.messageFlagsAdd(g.uids, ['\\Flagged'], { uid: true });
          else await client.messageFlagsRemove(g.uids, ['\\Flagged'], { uid: true });
        }
      });
    }
  }

  private async moveTo(account: AccountCredentials, ids: string[], target: SpecialKind | { path: string }): Promise<void> {
    const groups = this.groupByFolder(ids);
    if (groups.size === 0) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
    let targetPath: string;
    if (typeof target === 'string') {
      targetPath = await this.manager.withClient(account, (client) => ensureSpecial(client, target));
    } else {
      targetPath = target.path;
    }
    for (const [path, g] of groups) {
      if (path === targetPath) continue;
      await this.manager.withMailbox(account, path, false, async (client) => {
        checkValidity(client, g.uidValidity);
        await client.messageMove(g.uids, targetPath, { uid: true });
      });
    }
  }

  async move(account: AccountCredentials, ids: string[], folderId: string): Promise<void> {
    if (folderId === STARRED_FOLDER_ID || labelOfFolder(folderId)) {
      throw new MailError('BAD_REQUEST', 'Sanal klasöre taşıma yapılamaz.', 400);
    }
    const d = await this.manager.withClient(account, (client) => discover(client));
    if (folderId === 'inbox') {
      await this.moveTo(account, ids, { path: d.byKind.inbox ?? INBOX });
      return;
    }
    if ((SPECIAL_KINDS as string[]).includes(folderId)) {
      await this.moveTo(account, ids, folderId as SpecialKind);
      return;
    }
    if (d.pathToId.get(folderId) === undefined && !folderId) throw new MailError('NOT_FOUND', 'Hedef klasör bulunamadı.', 404);
    await this.moveTo(account, ids, { path: folderId });
  }

  async archive(account: AccountCredentials, ids: string[]): Promise<void> {
    await this.moveTo(account, ids, 'archive');
  }

  async trash(account: AccountCredentials, ids: string[]): Promise<void> {
    const d = await this.manager.withClient(account, (client) => discover(client));
    const trashPath = d.byKind.trash ?? (await this.manager.withClient(account, (client) => ensureSpecial(client, 'trash')));
    const groups = this.groupByFolder(ids);
    if (groups.size === 0) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
    for (const [path, g] of groups) {
      if (path === trashPath) {
        // Çöp kutusundaki ileti kalıcı olarak silinir.
        await this.manager.withMailbox(account, path, false, async (client) => {
          checkValidity(client, g.uidValidity);
          await client.messageDelete(g.uids, { uid: true });
        });
      } else {
        await this.manager.withMailbox(account, path, false, async (client) => {
          checkValidity(client, g.uidValidity);
          await client.messageMove(g.uids, trashPath, { uid: true });
        });
      }
    }
  }

  // ---- taslak & gönderme ----
  private async deleteDecodedMessage(account: AccountCredentials, messageId: string, expectedPath?: string): Promise<void> {
    const decoded = decodeMessageId(messageId);
    if (!decoded) return;
    if (expectedPath && decoded.folderPath !== expectedPath) return;
    try {
      await this.manager.withMailbox(account, decoded.folderPath, false, async (client) => {
        checkValidity(client, decoded.uidValidity);
        await client.messageDelete([decoded.uid], { uid: true });
      });
    } catch {
      // eski taslak zaten yoksa yoksay
    }
  }

  async deleteDraft(account: AccountCredentials, draftId: string): Promise<void> {
    const draftsPath = await this.ensureDraftsPath(account);
    await this.deleteDecodedMessage(account, draftId, draftsPath);
  }

  async saveDraft(account: AccountCredentials, draft: DraftInput, attachments: ResolvedAttachment[]): Promise<{ id: string }> {
    const draftsPath = await this.ensureDraftsPath(account);
    const localId = `<hp-taslak-${randomToken(9)}@${mailDomain(account)}>`;
    const mail: SendMailOptions = {
      from: fromHeader(account, draft.fromName),
      to: mailAddresses(draft.to),
      cc: mailAddresses(draft.cc),
      bcc: mailAddresses(draft.bcc),
      subject: draft.subject || '(Konu yok)',
      text: draft.text,
      html: draft.html || undefined,
      attachments: attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.mimeType })),
      inReplyTo: draft.inReplyTo,
      references: draft.references?.join(' '),
      messageId: localId,
    };
    const raw = await buildRaw(mail);
    const result = await this.manager.withClient(account, async (client) => {
      const appended = await client.append(draftsPath, raw, ['\\Draft', '\\Seen']);
      let uid: number | undefined = appended && appended.uid ? appended.uid : undefined;
      let validity = '';
      await this.manager.withMailbox(account, draftsPath, false, async (c2) => {
        validity = uidValidityOf(c2);
        if (!uid) {
          const found = await c2.search({ header: { 'Message-ID': localId } }, { uid: true });
          if (found && found.length > 0) uid = found[found.length - 1];
        }
      });
      if (!uid || !validity) throw new MailError('IMAP_ERROR', 'Taslak kaydedilemedi. Lütfen tekrar deneyin.', 502);
      return { id: encodeMessageId(draftsPath, validity, uid) };
    });
    if (draft.draftId && draft.draftId !== result.id) {
      await this.deleteDecodedMessage(account, draft.draftId, draftsPath);
    }
    return result;
  }

  private async smtpSend(account: AccountCredentials, mail: SendMailOptions): Promise<void> {
    const transport = await this.createSmtpTransport(account);
    try {
      await transport.sendMail(mail);
    } catch {
      throw new MailError('SMTP_ERROR', 'Posta gönderilemedi. Lütfen biraz sonra tekrar deneyin.', 502);
    } finally {
      transport.close();
    }
  }

  async send(
    account: AccountCredentials,
    message: DraftInput,
    attachments: ResolvedAttachment[],
    _mode: ComposeMode,
  ): Promise<{ messageId: string }> {
    const messageId = `<hp-${randomToken(12)}@${mailDomain(account)}>`;
    const mail: SendMailOptions = {
      from: fromHeader(account, message.fromName),
      to: mailAddresses(message.to),
      cc: mailAddresses(message.cc),
      bcc: mailAddresses(message.bcc),
      subject: message.subject || '(Konu yok)',
      text: message.text,
      html: message.html || undefined,
      attachments: attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.mimeType })),
      inReplyTo: message.inReplyTo,
      references: message.references?.join(' '),
      messageId,
    };
    if (message.encrypted) {
      // Uçtan uca şifreli: gövde ve ekler tarayıcıda şifrelendi; burada yalnız PGP/MIME zarfı kurulur.
      const raw = await buildEncryptedRaw(mail, message.encrypted);
      const envelope = {
        from: account.email,
        to: [...message.to, ...message.cc, ...message.bcc].map((a) => a.email),
      };
      await this.smtpSend(account, { envelope, raw });
      await this.appendSent(account, raw);
      await this.dropDraft(account, message.draftId);
      return { messageId };
    }

    await this.smtpSend(account, mail);

    await this.appendSent(account, await buildRaw(mail).catch(() => null));
    await this.dropDraft(account, message.draftId);
    return { messageId };
  }

  /** Gönderilenler klasörüne kopya (başarısız olsa da gönderim tamamlanmış sayılır). */
  private async appendSent(account: AccountCredentials, raw: Buffer | null): Promise<void> {
    if (!raw) return;
    try {
      const sentPath = await this.manager.withClient(account, (client) => ensureSpecial(client, 'sent'));
      await this.manager.withClient(account, (client) => client.append(sentPath, raw, ['\\Seen']));
    } catch {
      // kopyalama hatası sessizce yutulur; günlüğe içerik yazılmaz
    }
  }

  private async dropDraft(account: AccountCredentials, draftId: string | undefined): Promise<void> {
    if (!draftId) return;
    try {
      const draftsPath = await this.ensureDraftsPath(account);
      await this.deleteDecodedMessage(account, draftId, draftsPath);
    } catch {
      // eski taslak silinemezse gönderim yine de başarılıdır
    }
  }

  async getAttachment(account: AccountCredentials, messageId: string, attachmentId: string) {
    const decoded = decodeMessageId(messageId);
    if (!decoded) throw new MailError('NOT_FOUND', 'Ek bulunamadı.', 404);
    const detail = await this.manager.withMailbox(account, decoded.folderPath, true, async (client) => {
      checkValidity(client, decoded.uidValidity);
      const f = await client.fetchOne(String(decoded.uid), { uid: true, source: true }, { uid: true });
      if (!f || !f.source) return null;
      return parseSource(f.source);
    });
    if (!detail) throw new MailError('NOT_FOUND', 'Ek bulunamadı.', 404);
    const list = attachmentsOf(detail);
    const found = list.find((a) => a.id === attachmentId);
    if (!found) throw new MailError('NOT_FOUND', 'Ek bulunamadı.', 404);
    return { filename: found.filename, mimeType: found.mimeType, content: found.content };
  }

  async getContacts(account: AccountCredentials, query: string): Promise<Address[]> {
    const self = account.email.trim().toLowerCase();
    const key = connectionKey(account);
    const cached = this.contactCache.get(key);
    let all: Address[];
    if (cached && Date.now() - cached.at < 60_000) {
      all = cached.list;
    } else {
      const d = await this.manager.withClient(account, (client) => discover(client));
      const out: Address[] = [];
      const seen = new Set<string>();
      const collect = async (path: string | undefined, count: number): Promise<void> => {
        if (!path) return;
        try {
          await this.manager.withMailbox(account, path, true, async (client) => {
            if (!client.mailbox) return;
            const upper = Number(client.mailbox.uidNext) - 1;
            if (upper < 1) return;
            const low = Math.max(1, upper - count + 1);
            const fetched = await client.fetchAll(`${low}:${upper}`, { uid: true, envelope: true }, { uid: true });
            for (const f of fetched) {
              const env = f.envelope;
              const list = [...envelopeAddresses(env?.from), ...envelopeAddresses(env?.to), ...envelopeAddresses(env?.cc)];
              for (const a of list) {
                const k = a.email.toLowerCase();
                if (seen.has(k) || k === self) continue;
                seen.add(k);
                out.push(a);
              }
            }
          });
        } catch {
          // klasör okunamazsa atla
        }
      };
      await collect(d.byKind.inbox ?? INBOX, 80);
      await collect(d.byKind.sent, 60);
      all = out.slice(0, 300);
      this.contactCache.set(key, { at: Date.now(), list: all });
    }
    const q = query.trim().toLocaleLowerCase('tr-TR');
    const filtered = q ? all.filter((a) => `${a.name} ${a.email}`.toLocaleLowerCase('tr-TR').includes(q)) : all;
    return filtered.slice(0, 8);
  }

  async watch(account: AccountCredentials, listener: (event: MailEvent) => void): Promise<WatchHandle> {
    return this.manager.watch(account, listener);
  }
}
