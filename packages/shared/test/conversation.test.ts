import { describe, expect, it } from 'vitest';
import {
  buildConversations,
  decodeConversationId,
  displaySubject,
  encodeConversationId,
  filterThread,
  normalizeSubject,
  stripSubjectPrefixes,
  summarizeThread,
  threadKeyFor,
  type MessageSummary,
} from '../src';

function msg(partial: Partial<MessageSummary> & { id: string; date: string }): MessageSummary {
  return {
    folderId: 'inbox',
    subject: 'Konu',
    from: { name: 'Ayşe Kaya', email: 'ayse@example.com' },
    to: [{ name: 'Yeşil Vadi', email: 'info@yesilvadi.com' }],
    preview: '',
    unread: false,
    starred: false,
    hasAttachments: false,
    ...partial,
    threadKey: partial.threadKey ?? threadKeyFor(partial.subject ?? 'Konu', partial.messageId, partial.id),
  };
}

describe('konu normalleştirme (Türkçe)', () => {
  it('Re / Yanıt / YNT öneklerini büyük-küçük harf duyarsız Türkçe kurallarla temizler', () => {
    expect(stripSubjectPrefixes('RE: Fatura İşlemi')).toBe('Fatura İşlemi');
    expect(stripSubjectPrefixes('Yanıt: fatura işlemi')).toBe('fatura işlemi');
    expect(stripSubjectPrefixes('YNT: FATURA İŞLEMİ')).toBe('FATURA İŞLEMİ');
    expect(stripSubjectPrefixes('Re: RE: Yanıt: konu')).toBe('konu');
    expect(stripSubjectPrefixes('Re[2]: Deneme')).toBe('Deneme');
  });

  it('İ/I dönüşümü Türkçe kurallarına göre yapılır', () => {
    expect(normalizeSubject('İADE TALEBİ')).toBe('iade talebi');
    expect(normalizeSubject('iade talebi')).toBe('iade talebi');
    expect(normalizeSubject('IŞIK')).toBe('ışık');
  });

  it('Fwd/İlet önekleri konuşma anahtarını değiştirmez (önek değildir)', () => {
    expect(normalizeSubject('Fwd: Sipariş')).toBe('fwd: sipariş');
    expect(normalizeSubject('İlet: Sipariş')).toBe('ilet: sipariş');
    expect(threadKeyFor('Fwd: Sipariş')).not.toBe(threadKeyFor('Sipariş'));
  });

  it('aynı normalize konu aynı anahtarı verir', () => {
    const a = threadKeyFor('RE: Siparişim nerede?');
    const b = threadKeyFor('Yanıt: siparişim nerede?');
    const c = threadKeyFor('  siparişim   nerede? ');
    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(a.startsWith('s.')).toBe(true);
  });

  it('boş konular mesaj kimliğine göre ayrı anahtar alır', () => {
    const a = threadKeyFor('', '<a@x>', 'm1');
    const b = threadKeyFor('(Konu yok)', '<b@x>', 'm2');
    expect(a).not.toBe(b);
    expect(a.startsWith('m.')).toBe(true);
    expect(threadKeyFor('', '', 'm1')).toBe(threadKeyFor('Re:', '', 'm1'));
  });

  it('görünen konu önekleri temizlenir, boşsa (Konu yok)', () => {
    expect(displaySubject('Re: Re: Fatura')).toBe('Fatura');
    expect(displaySubject('  ')).toBe('(Konu yok)');
  });
});

describe('konuşma gruplama', () => {
  const messages: MessageSummary[] = [
    msg({ id: 'm1', date: '2026-12-18T09:00:00.000Z', subject: 'Siparişim nerede?', unread: true }),
    msg({ id: 'm2', date: '2026-12-18T10:00:00.000Z', subject: 'RE: Siparişim nerede?', unread: false, folderId: 'sent' }),
    msg({ id: 'm3', date: '2026-12-18T11:00:00.000Z', subject: 'Yanıt: siparişim NEREDE?', unread: true, starred: true }),
    msg({ id: 'm4', date: '2026-12-17T08:00:00.000Z', subject: 'Fatura talebi' }),
  ];

  it('aynı konudaki iletileri tek konuşmada toplar ve en yeniyi seçer', () => {
    const convs = buildConversations(messages);
    expect(convs).toHaveLength(2);
    const thread = convs.find((c) => c.latest.id === 'm3')!;
    expect(thread.messageCount).toBe(3);
    expect(thread.unreadCount).toBe(2);
    expect(thread.starred).toBe(true);
    expect(thread.latest.id).toBe('m3');
    expect(thread.latestDate).toBe('2026-12-18T11:00:00.000Z');
    expect(thread.participants.length).toBeGreaterThan(0);
    expect(thread.id).toBe(encodeConversationId('inbox', threadKeyFor('Siparişim nerede?')));
  });

  it('konuşma kimliği klasör ve konu anahtarını geri çözer', () => {
    const id = encodeConversationId('siparisler', threadKeyFor('Fatura talebi'));
    expect(decodeConversationId(id)).toEqual({ folderId: 'siparisler', threadKey: threadKeyFor('Fatura talebi') });
    expect(decodeConversationId('bozuk')).toBeNull();
    expect(decodeConversationId('###.x.y')).toBeNull();
  });

  it('filterThread yalnızca anahtara uyanları döndürür', () => {
    const key = threadKeyFor('Siparişim nerede?');
    expect(filterThread(messages, key).map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('summarizeThread boş listede hata verir', () => {
    expect(() => summarizeThread([])).toThrow();
  });

  it('yeni ileti özeti en yeniye göre sıralanır', () => {
    const convs = buildConversations(messages);
    expect(convs[0]!.latest.id).toBe('m3');
    expect(convs[1]!.subject).toBe('Fatura talebi');
  });
});
