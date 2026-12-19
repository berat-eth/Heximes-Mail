import { describe, expect, it } from 'vitest';
import { ACCOUNT_COLORS, defaultAccountColor, mergeInboxes, normalizeSettings } from '../src';

const item = (id: string, latestDate: string) => ({ id, latestDate });
const d = (h: number) => `2026-12-19T${String(h).padStart(2, '0')}:00:00Z`;

describe('mergeInboxes', () => {
  it('tarihe göre yeniden eskiye sıralar, eşitlikte hesap kimliğine bakar', () => {
    const { items, needMore } = mergeInboxes([
      { accountId: 'b', items: [item('b1', d(10)), item('b2', d(8))], hasMore: false },
      { accountId: 'a', items: [item('a1', d(10)), item('a2', d(9))], hasMore: false },
    ]);
    expect(items.map((x) => x.item.id)).toEqual(['a1', 'b1', 'a2', 'b2']);
    expect(needMore).toEqual([]);
  });

  it('sayfası dolu hesabın en eski iletisinden eskileri, eksik sayfa gelene dek göstermez', () => {
    const { items, needMore } = mergeInboxes([
      { accountId: 'a', items: [item('a1', d(12)), item('a2', d(11))], hasMore: true },
      { accountId: 'b', items: [item('b1', d(12)), item('b2', d(7))], hasMore: false },
    ]);
    // a'nın 11'den eskisi henüz bilinmiyor: b2 (07) gösterilmez.
    expect(items.map((x) => x.item.id)).toEqual(['a1', 'b1', 'a2']);
    expect(needMore).toEqual(['a']);
  });

  it('hiç ileti getirmemiş ama devamı olan hesap daha fazla ister', () => {
    const { items, needMore } = mergeInboxes([
      { accountId: 'a', items: [], hasMore: true },
      { accountId: 'b', items: [item('b1', d(5))], hasMore: false },
    ]);
    expect(needMore).toEqual(['a']);
    expect(items.map((x) => x.item.id)).toEqual(['b1']);
  });

  it('boş girdide boş döner', () => {
    expect(mergeInboxes([])).toEqual({ items: [], needMore: [] });
  });
});

describe('hesap rengi', () => {
  it('varsayılan renk hesap kimliğinden türer ve 0..7 aralığındadır', () => {
    for (const id of ['0000000000000000', 'ffffffffffffffff', 'a1b2c3d4e5f60718']) {
      const c = defaultAccountColor(id);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThan(ACCOUNT_COLORS);
      expect(defaultAccountColor(id)).toBe(c);
    }
  });

  it('normalizeSettings geçersiz rengi yedek renge çevirir', () => {
    expect(normalizeSettings({ accountColor: 3 }, 6).accountColor).toBe(3);
    expect(normalizeSettings({ accountColor: 9 }, 6).accountColor).toBe(6);
    expect(normalizeSettings({ accountColor: 1.5 }, 6).accountColor).toBe(6);
    expect(normalizeSettings({}, 4).accountColor).toBe(4);
  });
});
