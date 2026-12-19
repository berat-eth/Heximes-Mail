import type { Address, ConversationSummary, MessageSummary } from './types';

// Konuşma gruplama: referans başlıkları yerine sade, iki sağlayıcıda da aynı sonucu veren
// "normalize konu" anahtarı kullanılır. Türkçe büyük/küçük harf kuralları uygulanır.

const PREFIX_RE = /^(re|yanıt|ynt)\s*(\[\d+\])?\s*:\s*/u;
const EMPTY_SUBJECTS = new Set(['', '(konu yok)', 'konu yok', '(no subject)', 'no subject']);
const MAX_KEY_SUBJECT = 120;

export function stripSubjectPrefixes(subject: string): string {
  let s = subject.trim();
  for (let i = 0; i < 20; i += 1) {
    const lower = s.toLocaleLowerCase('tr-TR');
    const m = PREFIX_RE.exec(lower);
    if (!m) break;
    s = s.slice(m[0].length).trim();
  }
  return s;
}

export function normalizeSubject(subject: string): string {
  return stripSubjectPrefixes(subject).replace(/\s+/g, ' ').trim().toLocaleLowerCase('tr-TR');
}

export function displaySubject(subject: string): string {
  const s = stripSubjectPrefixes(subject).replace(/\s+/g, ' ').trim();
  return s || '(Konu yok)';
}

export function isThreadableSubject(subject: string): boolean {
  return !EMPTY_SUBJECTS.has(normalizeSubject(subject));
}

export function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(value: string): string {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4));
  const bin = atob(value.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Karşı taraf: ileti bizden çıktıysa ilk alıcı, değilse gönderen. Kendi adresimiz ortak katılımcı sayılmaz. */
export function counterpartOf(own: string, from: Address, to: Address[]): string {
  const me = own.trim().toLowerCase();
  const sender = from.email.trim().toLowerCase();
  if (sender !== me) return sender;
  return to.map((a) => a.email.trim().toLowerCase()).find((e) => e && e !== me) ?? me;
}

/**
 * İleti veya konuşma için kararlı anahtar: `s.<konu + karşı taraf>` ya da `m.<messageId>`.
 * Karşı taraf anahtarda olmazsa aynı konuyu yazan iki farklı müşteri tek konuşmada görünür.
 */
export function threadKeyFor(subject: string, messageId?: string, fallbackId = '', party = ''): string {
  const normalized = normalizeSubject(subject);
  if (!EMPTY_SUBJECTS.has(normalized)) {
    const base = normalized.slice(0, MAX_KEY_SUBJECT);
    return `s.${base64UrlEncode(party ? `${base}\n${party}` : base)}`;
  }
  const id = (messageId ?? '').trim() || fallbackId || 'bos';
  return `m.${base64UrlEncode(id)}`;
}

export function subjectFromThreadKey(threadKey: string): string | null {
  if (!threadKey.startsWith('s.')) return null;
  try {
    return base64UrlDecode(threadKey.slice(2)).split('\n')[0]!;
  } catch {
    return null;
  }
}

export function messageIdFromThreadKey(threadKey: string): string | null {
  if (!threadKey.startsWith('m.')) return null;
  try {
    return base64UrlDecode(threadKey.slice(2));
  } catch {
    return null;
  }
}

export function encodeConversationId(folderId: string, threadKey: string): string {
  return `${base64UrlEncode(folderId)}.${threadKey}`;
}

export function decodeConversationId(id: string): { folderId: string; threadKey: string } | null {
  const i = id.indexOf('.');
  if (i <= 0) return null;
  const threadKey = id.slice(i + 1);
  if (!threadKey.startsWith('s.') && !threadKey.startsWith('m.')) return null;
  try {
    return { folderId: base64UrlDecode(id.slice(0, i)), threadKey };
  } catch {
    return null;
  }
}

function timeOf(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

export function sortNewestFirst<T extends { date: string; id?: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => timeOf(b.date) - timeOf(a.date) || (a.id ?? '').localeCompare(b.id ?? ''));
}

export function uniqueParticipants(messages: Pick<MessageSummary, 'from' | 'to' | 'date'>[]): Address[] {
  const seen = new Set<string>();
  const out: Address[] = [];
  for (const m of sortNewestFirst(messages)) {
    for (const a of [m.from, ...m.to]) {
      const key = a.email.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(a);
    }
  }
  return out;
}

/** Aynı anahtara düşen iletileri tek konuşma özetine çevirir. */
export function summarizeThread(messages: MessageSummary[], fixedThreadKey?: string): ConversationSummary {
  if (messages.length === 0) throw new Error('Boş konuşma özetlenemez');
  const sorted = sortNewestFirst(messages);
  const latest = sorted[0]!;
  const threadKey = fixedThreadKey ?? threadKeyFor(latest.subject, latest.messageId, latest.id);
  const threadable = sorted.find((m) => isThreadableSubject(m.subject));
  const subject = displaySubject(threadable?.subject ?? latest.subject);
  return {
    id: encodeConversationId(latest.folderId, threadKey),
    folderId: latest.folderId,
    subject,
    messageCount: sorted.length,
    unreadCount: sorted.filter((m) => m.unread).length,
    starred: sorted.some((m) => m.starred),
    hasAttachments: sorted.some((m) => m.hasAttachments),
    latestDate: latest.date,
    participants: uniqueParticipants(sorted),
    latest,
  };
}

export function buildConversations(messages: MessageSummary[]): ConversationSummary[] {
  const groups = new Map<string, MessageSummary[]>();
  for (const m of messages) {
    const key = m.threadKey || threadKeyFor(m.subject, m.messageId, m.id);
    const list = groups.get(key);
    if (list) list.push(m);
    else groups.set(key, [m]);
  }
  const out: ConversationSummary[] = [];
  for (const [key, list] of groups) out.push(summarizeThread(list, key));
  return out.sort(
    (a, b) => timeOf(b.latestDate) - timeOf(a.latestDate) || a.id.localeCompare(b.id),
  );
}

/** Konuşma anahtarına göre süz; sağlayıcıların tam konuşma getirmesi için ortak kural. */
export function filterThread(messages: MessageSummary[], threadKey: string): MessageSummary[] {
  return messages.filter(
    (m) => (m.threadKey || threadKeyFor(m.subject, m.messageId, m.id)) === threadKey,
  );
}
