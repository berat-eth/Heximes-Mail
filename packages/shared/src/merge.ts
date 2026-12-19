/** Birleşik gelen kutusunda bir hesabın o ana kadar yüklenmiş sayfaları. */
export interface MergeSource<T> {
  accountId: string;
  /** Yeniden eskiye sıralı, yüklenmiş öğeler. */
  items: T[];
  /** Bu hesapta yüklenmemiş sayfa var mı? */
  hasMore: boolean;
}

export interface MergedItem<T> {
  accountId: string;
  item: T;
}

export interface MergeResult<T> {
  items: MergedItem<T>[];
  /** Daha fazla göstermek için sayfası yüklenmesi gereken hesaplar (boşsa liste bitti). */
  needMore: string[];
}

/**
 * Hesapların gelen kutularını tarihe göre birleştirir. Sayfası kalan her hesabın yüklü en eski
 * öğesinden daha eski öğeler gösterilmez: o hesabın henüz yüklenmemiş daha yeni posta ihtimali
 * kalmadığı sürece sıra yanlış olmasın.
 */
export function mergeInboxes<T extends { latestDate: string }>(sources: MergeSource<T>[]): MergeResult<T> {
  const time = (item: T): number => {
    const t = Date.parse(item.latestDate);
    return Number.isFinite(t) ? t : 0;
  };
  let cutoff = -Infinity;
  for (const s of sources) {
    if (!s.hasMore || s.items.length === 0) continue;
    cutoff = Math.max(cutoff, time(s.items[s.items.length - 1]!));
  }
  const merged: { accountId: string; item: T; t: number }[] = [];
  for (const s of sources) {
    for (const item of s.items) {
      const t = time(item);
      if (t >= cutoff) merged.push({ accountId: s.accountId, item, t });
    }
  }
  merged.sort((a, b) => b.t - a.t || a.accountId.localeCompare(b.accountId));
  // Kesim noktasını belirleyen (en eski öğesi en yeni olan) hesaplar bir sonraki sayfayı yüklemeli.
  const needMore: string[] = [];
  for (const s of sources) {
    if (!s.hasMore) continue;
    if (s.items.length === 0 || time(s.items[s.items.length - 1]!) >= cutoff) needMore.push(s.accountId);
  }
  return { items: merged.map(({ accountId, item }) => ({ accountId, item })), needMore };
}
