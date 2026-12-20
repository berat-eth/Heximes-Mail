import {
  STARRED_FOLDER_ID,
  labelForSubject,
  labelOfFolder,
  buildConversations,
  decodeConversationId,
  summarizeThread,
  threadKeyFor,
  type AccountCredentials,
  type Address,
  type ComposeMode,
  type ConversationDetail,
  type ConversationSummary,
  type DraftInput,
  type Folder,
  type MailEvent,
  type MailProvider,
  type MessageDetail,
  type MessageSummary,
  type Page,
  type ResolvedAttachment,
  type SearchQuery,
  type WatchHandle,
} from '@heximes/shared';
import { FAKE_CUSTOMERS } from '../fake-commerce';
import { MailError } from '../../../src/lib/errors';
import {
  FAKE_FOLDERS,
  THREAD_FOLDER_IDS,
  seedDemoAccounts,
  type FakeAccountSeed,
  type FakeAttachment,
  type FakeMessage,
} from './seed';

interface AccountState extends FakeAccountSeed {
  nextId: number;
}

const NEW_MAIL_TEMPLATES: { subject: string; body: string }[] = [
  { subject: 'Siparişim hakkında soru', body: 'Dün verdiğim siparişin tahmini teslim tarihini öğrenebilir miyim?' },
  { subject: 'İade talebim hakkında', body: 'İade talebimin durumunu öğrenmek istiyorum. Kargo kodunu ne zaman alabilirim?' },
  { subject: 'Faturamı tekrar gönderebilir misiniz?', body: 'Kasım ayına ait faturamı bulamıyorum. Tekrar paylaşabilir misiniz?' },
  { subject: 'Ürün stokta var mı?', body: 'Mağazanızda gördüğüm ürünün yeni sezonda tekrar geleceğini duydum. Stok bilgisi paylaşabilir misiniz?' },
  { subject: 'Teslimat adresi değişikliği', body: 'Siparişim henüz kargoya verilmediyse teslimat adresimi değiştirmek istiyorum.' },
  { subject: 'Kargo takip numarası çalışmıyor', body: 'Takip numarasını kargo firmasının sitesine girdiğimde kayıt bulunamadı diyor. Kontrol edebilir misiniz?' },
];

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function previewOf(m: FakeMessage): string {
  const source = m.text && m.text.trim() ? m.text : stripHtml(m.html ?? '');
  return source.replace(/\s+/g, ' ').trim().slice(0, 180);
}

function norm(value: string): string {
  return value.trim().toLocaleLowerCase('tr-TR');
}

function parseCursor(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  const n = Number.parseInt(cursor, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function paginate<T>(items: T[], cursor: string | null | undefined, limit: number): Page<T> {
  const offset = parseCursor(cursor);
  const slice = items.slice(offset, offset + limit);
  const next = offset + limit < items.length ? String(offset + limit) : null;
  return { items: slice, nextCursor: next };
}

export interface FakeProviderOptions {
  newMailIntervalMs?: number;
  now?: () => number;
}

export class FakeMailProvider implements MailProvider {
  readonly kind = 'test' as const;

  private readonly accounts = new Map<string, AccountState>();
  private readonly watchers = new Map<string, Set<(event: MailEvent) => void>>();
  private timer: NodeJS.Timeout | null = null;
  private incomingCounter = 0;
  private readonly intervalMs: number;
  private readonly now: () => number;

  constructor(opts: FakeProviderOptions = {}) {
    this.intervalMs = opts.newMailIntervalMs ?? 0;
    this.now = opts.now ?? (() => Date.now());
    for (const seed of seedDemoAccounts(this.now())) {
      this.accounts.set(seed.email, { ...seed, nextId: 1000 });
    }
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private account(email: string): AccountState {
    const acct = this.accounts.get(email.trim().toLowerCase());
    if (!acct) throw new MailError('AUTH', 'E-posta veya şifre hatalı.', 401);
    return acct;
  }

  private newId(acct: AccountState, prefix: string): string {
    acct.nextId += 1;
    return `${prefix}${acct.nextId}`;
  }

  private toSummary(m: FakeMessage): MessageSummary {
    return {
      id: m.id,
      folderId: m.folderId,
      threadKey: threadKeyFor(m.subject, m.messageId, m.id),
      subject: m.subject,
      from: m.from,
      to: m.to,
      date: m.date,
      preview: previewOf(m),
      unread: !m.seen && !m.draft,
      starred: m.flagged,
      hasAttachments: m.attachments.length > 0,
      messageId: m.messageId,
      inReplyTo: m.inReplyTo,
      references: m.references,
      isDraft: m.draft,
    };
  }

  private toDetail(m: FakeMessage): MessageDetail {
    return {
      ...this.toSummary(m),
      cc: m.cc,
      bcc: m.bcc,
      replyTo: m.replyTo,
      html: m.html,
      text: m.text,
      attachments: m.attachments.map((a) => ({
        id: a.id,
        filename: a.filename,
        size: a.size,
        mimeType: a.mimeType,
        inline: a.inline,
        contentId: a.contentId,
      })),
    };
  }

  private findMessage(acct: AccountState, id: string): FakeMessage | undefined {
    return acct.messages.find((m) => m.id === id);
  }

  private resolveAttachments(acct: AccountState, attachments: ResolvedAttachment[]): FakeAttachment[] {
    return attachments.map((a) => {
      const content = Buffer.from(a.content);
      return {
        id: this.newId(acct, 'u'),
        filename: a.filename,
        mimeType: a.mimeType,
        size: content.length,
        inline: false,
        content,
      };
    });
  }

  // ---- giriş ----

  async login(email: string, password: string) {
    const acct = this.accounts.get(email.trim().toLowerCase());
    if (!acct || acct.password !== password) {
      throw new MailError('AUTH', 'E-posta veya şifre hatalı.', 401);
    }
    return { mustChangePassword: acct.mustChangePassword };
  }

  async changePassword(email: string, current: string, next: string): Promise<void> {
    const acct = this.account(email);
    if (acct.password !== current) {
      throw new MailError('AUTH', 'Mevcut şifreniz doğru değil.', 400);
    }
    acct.password = next;
    acct.mustChangePassword = false;
  }

  // ---- klasörler ----

  private messagesInFolder(acct: AccountState, folderId: string): FakeMessage[] {
    if (folderId === STARRED_FOLDER_ID) {
      return acct.messages.filter(
        (m) => m.flagged && !m.draft && m.folderId !== 'trash' && m.folderId !== 'spam',
      );
    }
    const label = labelOfFolder(folderId);
    if (label) return acct.messages.filter((m) => m.folderId === 'inbox' && labelForSubject(m.subject) === label);
    return acct.messages.filter((m) => m.folderId === folderId);
  }

  async listFolders(account: AccountCredentials): Promise<Folder[]> {
    const acct = this.account(account.email);
    return FAKE_FOLDERS.map((f) => {
      const list = this.messagesInFolder(acct, f.id);
      const unread =
        f.kind === 'starred' ? list.length : list.filter((m) => !m.seen && !m.draft).length;
      return { id: f.id, name: f.name, kind: f.kind, group: f.group, unread, total: list.length };
    });
  }

  // ---- listeleme ----

  async listConversations(
    account: AccountCredentials,
    folderId: string,
    opts: { cursor?: string | null; limit: number },
  ): Promise<Page<ConversationSummary>> {
    const acct = this.account(account.email);
    if (!FAKE_FOLDERS.some((f) => f.id === folderId)) {
      throw new MailError('NOT_FOUND', 'Klasör bulunamadı.', 404);
    }
    const limit = Math.min(Math.max(opts.limit, 1), 100);
    const conversations = buildConversations(this.messagesInFolder(acct, folderId).map((m) => this.toSummary(m)));
    return paginate(conversations, opts.cursor, limit);
  }

  async getConversation(account: AccountCredentials, conversationId: string): Promise<ConversationDetail> {
    const acct = this.account(account.email);
    const decoded = decodeConversationId(conversationId);
    if (!decoded || !FAKE_FOLDERS.some((f) => f.id === decoded.folderId)) {
      throw new MailError('NOT_FOUND', 'Konuşma bulunamadı.', 404);
    }
    const { folderId, threadKey } = decoded;
    const inFolder = this.messagesInFolder(acct, folderId).filter(
      (m) => threadKeyFor(m.subject, m.messageId, m.id) === threadKey,
    );
    if (inFolder.length === 0) throw new MailError('NOT_FOUND', 'Konuşma bulunamadı.', 404);

    // Konuşma akışı: gelen kutusu, gönderilen, arşiv ve özel klasörlerdeki aynı başlıklı iletiler.
    const pool = folderId === 'trash' || folderId === 'spam' || folderId === 'drafts'
      ? [folderId]
      : THREAD_FOLDER_IDS;
    const gathered = acct.messages.filter(
      (m) => pool.includes(m.folderId) && !((folderId === 'drafts') !== m.draft) && threadKeyFor(m.subject, m.messageId, m.id) === threadKey,
    );
    const source = gathered.length > 0 ? gathered : inFolder;
    const byDate = [...source].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const summary = summarizeThread(byDate.map((m) => this.toSummary(m)), threadKey);
    return { ...summary, id: conversationId, folderId, messages: byDate.map((m) => this.toDetail(m)) };
  }

  async getMessage(account: AccountCredentials, messageId: string): Promise<MessageDetail> {
    const acct = this.account(account.email);
    const msg = this.findMessage(acct, messageId);
    if (!msg) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
    return this.toDetail(msg);
  }

  // ---- arama ----

  async search(account: AccountCredentials, query: SearchQuery): Promise<Page<ConversationSummary>> {
    const acct = this.account(account.email);
    const limit = Math.min(Math.max(query.limit ?? 30, 1), 100);
    const q = norm(query.q ?? '');
    const from = norm(query.from ?? '');
    const subject = norm(query.subject ?? '');
    const body = norm(query.body ?? '');
    const afterTs = query.after ? Date.parse(`${query.after}T00:00:00`) : null;
    const beforeTs = query.before ? Date.parse(`${query.before}T23:59:59.999`) : null;

    const matches = acct.messages.filter((m) => {
      if (query.folderId && query.folderId !== 'all') {
        if (m.folderId !== query.folderId) return false;
      } else if (m.folderId === 'trash' || m.folderId === 'spam' || m.folderId === 'drafts') {
        return false;
      }
      const bodyText = norm(`${m.text ?? ''} ${stripHtml(m.html ?? '')}`);
      if (from && !norm(`${m.from.name} ${m.from.email}`).includes(from)) return false;
      if (subject && !norm(m.subject).includes(subject)) return false;
      if (body && !bodyText.includes(body)) return false;
      if (q) {
        const participants = norm([m.from, ...m.to, ...m.cc].map((a) => `${a.name} ${a.email}`).join(' '));
        if (!norm(m.subject).includes(q) && !participants.includes(q) && !bodyText.includes(q)) return false;
      }
      if (query.hasAttachment && !m.attachments.some((a) => !a.inline)) return false;
      if (query.unread && (m.seen || m.draft)) return false;
      const ts = Date.parse(m.date);
      if (afterTs !== null && !Number.isNaN(afterTs) && ts < afterTs) return false;
      if (beforeTs !== null && !Number.isNaN(beforeTs) && ts > beforeTs) return false;
      return true;
    });

    const conversations = buildConversations(matches.map((m) => this.toSummary(m)));
    return paginate(conversations, query.cursor, limit);
  }

  // ---- değiştirme ----

  async setFlags(account: AccountCredentials, ids: string[], patch: { seen?: boolean; starred?: boolean }): Promise<void> {
    const acct = this.account(account.email);
    let touched = 0;
    for (const id of ids) {
      const msg = this.findMessage(acct, id);
      if (!msg) continue;
      touched += 1;
      if (typeof patch.seen === 'boolean') msg.seen = patch.seen;
      if (typeof patch.starred === 'boolean') msg.flagged = patch.starred;
    }
    if (touched === 0) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
  }

  async move(account: AccountCredentials, ids: string[], folderId: string): Promise<void> {
    const acct = this.account(account.email);
    if (!FAKE_FOLDERS.some((f) => f.id === folderId && f.kind !== 'starred' && f.kind !== 'label')) {
      throw new MailError('NOT_FOUND', 'Hedef klasör bulunamadı.', 404);
    }
    let touched = 0;
    for (const id of ids) {
      const msg = this.findMessage(acct, id);
      if (!msg) continue;
      msg.folderId = folderId;
      touched += 1;
    }
    if (touched === 0) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
  }

  async archive(account: AccountCredentials, ids: string[]): Promise<void> {
    await this.move(account, ids, 'archive');
  }

  async trash(account: AccountCredentials, ids: string[]): Promise<void> {
    const acct = this.account(account.email);
    const set = new Set(ids);
    let touched = 0;
    for (const msg of [...acct.messages]) {
      if (!set.has(msg.id)) continue;
      touched += 1;
      if (msg.folderId === 'trash') {
        const index = acct.messages.indexOf(msg);
        if (index >= 0) acct.messages.splice(index, 1);
      } else {
        msg.folderId = 'trash';
      }
    }
    if (touched === 0) throw new MailError('NOT_FOUND', 'Posta bulunamadı.', 404);
  }

  // ---- taslak & gönderme ----

  async saveDraft(account: AccountCredentials, draft: DraftInput, attachments: ResolvedAttachment[]): Promise<{ id: string }> {
    const acct = this.account(account.email);
    const nowIso = new Date(this.now()).toISOString();
    const existing = draft.draftId ? this.findMessage(acct, draft.draftId) : undefined;
    if (existing && existing.draft) {
      existing.to = draft.to;
      existing.cc = draft.cc;
      existing.bcc = draft.bcc;
      existing.subject = draft.subject;
      existing.html = draft.html || undefined;
      existing.text = draft.text;
      existing.date = nowIso;
      existing.attachments = this.resolveAttachments(acct, attachments);
      return { id: existing.id };
    }
    const id = this.newId(acct, 'd');
    acct.messages.push({
      id,
      folderId: 'drafts',
      subject: draft.subject,
      from: { name: account.email, email: account.email },
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      date: nowIso,
      text: draft.text,
      html: draft.html || undefined,
      attachments: this.resolveAttachments(acct, attachments),
      seen: true,
      flagged: false,
      draft: true,
      messageId: `<${id}@taslak.heximes.local>`,
      inReplyTo: draft.inReplyTo,
      references: draft.references,
    });
    return { id };
  }

  async deleteDraft(account: AccountCredentials, draftId: string): Promise<void> {
    const acct = this.account(account.email);
    const msg = this.findMessage(acct, draftId);
    if (msg && msg.draft) {
      const index = acct.messages.indexOf(msg);
      if (index >= 0) acct.messages.splice(index, 1);
    }
  }

  async send(
    account: AccountCredentials,
    message: DraftInput,
    attachments: ResolvedAttachment[],
    _mode: ComposeMode,
  ): Promise<{ messageId: string }> {
    const acct = this.account(account.email);
    if (message.draftId) await this.deleteDraft(account, message.draftId);
    const id = this.newId(acct, 's');
    const messageId = `<${id}@gonderilen.heximes.local>`;
    acct.messages.push({
      id,
      folderId: 'sent',
      subject: message.subject.trim() || '(Konu yok)',
      from: { name: account.email, email: account.email },
      to: message.to,
      cc: message.cc,
      bcc: message.bcc,
      date: new Date(this.now()).toISOString(),
      // Şifreli gönderimde sağlayıcı yalnız zırhlı iletiyi görür.
      text: message.encrypted ?? message.text,
      html: message.encrypted ? undefined : message.html || undefined,
      attachments: this.resolveAttachments(acct, attachments),
      seen: true,
      flagged: false,
      draft: false,
      messageId,
      inReplyTo: message.inReplyTo,
      references: message.references,
    });
    return { messageId };
  }

  async getAttachment(account: AccountCredentials, messageId: string, attachmentId: string) {
    const acct = this.account(account.email);
    const msg = this.findMessage(acct, messageId);
    const att = msg?.attachments.find((a) => a.id === attachmentId);
    if (!att) throw new MailError('NOT_FOUND', 'Ek bulunamadı.', 404);
    return { filename: att.filename, mimeType: att.mimeType, content: att.content };
  }

  async getContacts(account: AccountCredentials, query: string): Promise<Address[]> {
    const acct = this.account(account.email);
    const q = norm(query);
    const seen = new Set<string>();
    const out: Address[] = [];
    const sorted = [...acct.messages].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    for (const m of sorted) {
      for (const a of [m.from, ...m.to]) {
        const key = a.email.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (q && !norm(`${a.name} ${a.email}`).includes(q)) continue;
        out.push(a);
        if (out.length >= 8) return out;
      }
    }
    return out;
  }

  // ---- canlı yeni posta ----

  private nextIncoming(acct: AccountState): void {
    const customer = FAKE_CUSTOMERS[this.incomingCounter % FAKE_CUSTOMERS.length]!;
    const template = NEW_MAIL_TEMPLATES[this.incomingCounter % NEW_MAIL_TEMPLATES.length]!;
    this.incomingCounter += 1;
    const id = this.newId(acct, 'i');
    const text = `Merhaba,\n\n${template.body}\n\nTeşekkürler,\n${customer.name}`;
    acct.messages.push({
      id,
      folderId: 'inbox',
      subject: `${template.subject} — ${customer.name}`,
      from: { name: customer.name, email: customer.email },
      to: [{ name: acct.email, email: acct.email }],
      cc: [],
      bcc: [],
      date: new Date(this.now()).toISOString(),
      text,
      attachments: [],
      seen: false,
      flagged: false,
      draft: false,
      messageId: `<${id}@posta.heximes.local>`,
    });
  }

  private tick(): void {
    for (const [email, set] of this.watchers) {
      if (set.size === 0) continue;
      const acct = this.accounts.get(email);
      if (!acct) continue;
      this.nextIncoming(acct);
      for (const listener of set) listener({ type: 'new-mail', folderId: 'inbox' });
    }
  }

  async watch(account: AccountCredentials, listener: (event: MailEvent) => void): Promise<WatchHandle> {
    const email = account.email.trim().toLowerCase();
    this.account(email);
    let set = this.watchers.get(email);
    if (!set) {
      set = new Set();
      this.watchers.set(email, set);
    }
    set.add(listener);
    if (this.intervalMs > 0 && !this.timer) {
      this.timer = setInterval(() => this.tick(), this.intervalMs);
      this.timer.unref?.();
    }
    let closed = false;
    return {
      close: () => {
        if (closed) return;
        closed = true;
        const current = this.watchers.get(email);
        current?.delete(listener);
        if (current && current.size === 0) this.watchers.delete(email);
        if (this.watchers.size === 0 && this.timer) {
          clearInterval(this.timer);
          this.timer = null;
        }
      },
    };
  }
}

