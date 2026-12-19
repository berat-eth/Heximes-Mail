import { describe, expect, it } from 'vitest';
import { buildConversations, counterpartOf, subjectFromThreadKey, threadKeyFor, type MessageSummary } from '../src';

const own = 'magaza@ornek.com';
const msg = (id: string, from: string, to: string, subject: string): MessageSummary => {
  const f = { name: '', email: from };
  const t = [{ name: '', email: to }];
  return {
    id, folderId: 'inbox', subject, from: f, to: t, date: '2026-12-19T10:00:00Z', preview: '',
    unread: false, starred: false, hasAttachments: false, messageId: `<${id}@x>`,
    threadKey: threadKeyFor(subject, `<${id}@x>`, id, counterpartOf(own, f, t)),
  };
};

describe('karşı tarafa göre konuşma', () => {
  it('aynı konuyu yazan iki müşteri birleşmez, yanıtımız doğru müşteriye eklenir', () => {
    const list = buildConversations([
      msg('1', 'ayse@a.com', own, 'Siparişim nerede?'),
      msg('2', 'ali@b.com', own, 'Siparişim nerede?'),
      msg('3', own, 'Ayse@a.com', 'Re: Siparişim nerede?'),
    ]);
    expect(list.map((c) => c.messageCount).sort()).toEqual([1, 2]);
  });
  it('anahtardan konu geri okunur', () => {
    expect(subjectFromThreadKey(threadKeyFor('Fatura', '', '', 'ali@b.com'))).toBe('fatura');
  });
});
