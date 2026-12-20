import type { QueryClient, QueryKey } from '@tanstack/react-query';
import {
  STARRED_FOLDER_ID,
  labelOfFolder,
  type ConversationDetail,
  type ConversationSummary,
} from '@heximes/shared';
import { errorMessage, type Api } from './api';
import {
  invalidateMail,
  updateConvCaches,
  updateConversationDetail,
  type ConvPages,
} from './queries';

export type BulkAction = 'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'trash' | 'move';

export type ToastPush = (t: {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: 'default' | 'error';
  durationMs?: number;
}) => void;

const UNDO_MS = 5000;

const LABELS: Record<BulkAction, string> = {
  read: 'Okundu olarak işaretlendi.',
  unread: 'Okunmadı olarak işaretlendi.',
  star: 'Yıldızlara eklendi.',
  unstar: 'Yıldızdan çıkarıldı.',
  archive: 'Arşivlendi.',
  trash: 'Çöp kutusuna taşındı.',
  move: 'Taşındı.',
};

export async function fetchConversationDetail(
  qc: QueryClient,
  api: Api,
  id: string,
): Promise<ConversationDetail | null> {
  try {
    return await qc.ensureQueryData({
      queryKey: ['conversation', id],
      queryFn: () => api.conversation(id),
      staleTime: 10_000,
    });
  } catch {
    return null;
  }
}

function snapshotCaches(qc: QueryClient): Array<[QueryKey, unknown]> {
  return [
    ...qc.getQueriesData<ConvPages>({ queryKey: ['conversations'] }),
    ...qc.getQueriesData<ConvPages>({ queryKey: ['search'] }),
    ...qc.getQueriesData<ConversationDetail>({ queryKey: ['conversation'] }),
  ];
}

function restoreCaches(qc: QueryClient, snapshots: Array<[QueryKey, unknown]>): void {
  for (const [key, data] of snapshots) qc.setQueryData(key, data);
}

function optimisticDetail(
  qc: QueryClient,
  ids: Set<string>,
  action: BulkAction,
): void {
  qc.setQueriesData<ConversationDetail>({ queryKey: ['conversation'] }, (old) => {
    if (!old || !ids.has(old.id)) return old;
    switch (action) {
      case 'read':
        return {
          ...old,
          unreadCount: 0,
          latest: { ...old.latest, unread: false },
          messages: old.messages.map((m) => (m.unread ? { ...m, unread: false } : m)),
        };
      case 'unread':
        return {
          ...old,
          unreadCount: Math.max(1, old.unreadCount),
          latest: { ...old.latest, unread: true },
          messages: old.messages.map((m) => (m.unread ? m : { ...m, unread: true })),
        };
      case 'star':
        return {
          ...old,
          starred: true,
          latest: { ...old.latest, starred: true },
          messages: old.messages.map((m) => (m.id === old.latest.id ? { ...m, starred: true } : m)),
        };
      case 'unstar':
        return {
          ...old,
          starred: false,
          latest: { ...old.latest, starred: false },
          messages: old.messages.map((m) => (m.starred ? { ...m, starred: false } : m)),
        };
      default:
        return old;
    }
  });
}

/**
 * Toplu işlemi hemen iyimser olarak uygular, gerçek API çağrısını 5 saniye erteler.
 * `qc` ve `api` işlem başladığı andaki hesaba aittir; geri alma süresi boyunca başka hesaba kaymaz.
 * "Geri al" tıklanırsa çağrı iptal edilir ve önbellek anlık görüntüden geri yüklenir.
 */
export async function applyBulk(
  qc: QueryClient,
  api: Api,
  push: ToastPush,
  action: BulkAction,
  convs: ConversationSummary[],
  folderId: string,
  targetFolderId?: string,
): Promise<void> {
  if (convs.length === 0) return;
  const idSet = new Set(convs.map((c) => c.id));
  const messageIds: string[] = [];

  if (action === 'archive' || action === 'trash' || action === 'move') {
    const scope = folderId === STARRED_FOLDER_ID || labelOfFolder(folderId) ? 'inbox' : folderId;
    for (const conv of convs) {
      if (conv.latest.isDraft) {
        messageIds.push(conv.latest.id);
        continue;
      }
      const detail = await fetchConversationDetail(qc, api, conv.id);
      if (!detail) {
        messageIds.push(conv.latest.id);
        continue;
      }
      const scoped = detail.messages.filter((m) => m.folderId === scope).map((m) => m.id);
      if (scoped.length > 0) messageIds.push(...scoped);
      else messageIds.push(conv.latest.id);
    }
  } else if (action === 'star') {
    for (const conv of convs) messageIds.push(conv.latest.id);
  } else {
    for (const conv of convs) {
      const detail = await fetchConversationDetail(qc, api, conv.id);
      if (detail) messageIds.push(...detail.messages.map((m) => m.id));
      else messageIds.push(conv.latest.id);
    }
  }

  const uniqueIds = Array.from(new Set(messageIds));
  if (uniqueIds.length === 0) {
    push({ message: 'İşlem yapılacak ileti bulunamadı.', tone: 'error' });
    return;
  }

  const snapshots = snapshotCaches(qc);

  updateConvCaches(qc, (c) => {
    if (!idSet.has(c.id)) return c;
    switch (action) {
      case 'read':
        return { ...c, unreadCount: 0, latest: { ...c.latest, unread: false } };
      case 'unread':
        return { ...c, unreadCount: Math.max(1, c.unreadCount), latest: { ...c.latest, unread: true } };
      case 'star':
        return { ...c, starred: true, latest: { ...c.latest, starred: true } };
      case 'unstar':
        return { ...c, starred: false, latest: { ...c.latest, starred: false } };
      case 'archive':
        return folderId === 'archive' ? c : null;
      case 'trash':
        return folderId === 'trash' ? c : null;
      case 'move':
        return targetFolderId === folderId ? c : null;
    }
  });
  optimisticDetail(qc, idSet, action);

  let committed = false;
  const commit = async () => {
    if (committed) return;
    committed = true;
    try {
      if (action === 'read') await api.setFlags(uniqueIds, { seen: true });
      else if (action === 'unread') await api.setFlags(uniqueIds, { seen: false });
      else if (action === 'star') await api.setFlags(uniqueIds, { starred: true });
      else if (action === 'unstar') await api.setFlags(uniqueIds, { starred: false });
      else if (action === 'archive') await api.archive(uniqueIds);
      else if (action === 'trash') await api.trash(uniqueIds);
      else if (action === 'move' && targetFolderId) await api.move(uniqueIds, targetFolderId);
    } catch (err) {
      restoreCaches(qc, snapshots);
      push({ message: `İşlem tamamlanamadı: ${errorMessage(err)}`, tone: 'error' });
    } finally {
      invalidateMail(qc);
    }
  };

  const timer = window.setTimeout(() => {
    void commit();
  }, UNDO_MS);

  const label =
    convs.length > 1
      ? `${convs.length} konuşma: ${LABELS[action].toLocaleLowerCase('tr-TR')}`
      : LABELS[action];
  push({
    message: label,
    actionLabel: 'Geri al',
    durationMs: UNDO_MS,
    onAction: () => {
      window.clearTimeout(timer);
      committed = true;
      restoreCaches(qc, snapshots);
      invalidateMail(qc);
      push({ message: 'İşlem geri alındı.' });
    },
  });
}

export function patchConvStar(qc: QueryClient, convId: string, starred: boolean): void {
  updateConvCaches(qc, (c) =>
    c.id === convId ? { ...c, starred, latest: { ...c.latest, starred } } : c,
  );
  updateConversationDetail(qc, convId, (d) => ({
    ...d,
    starred,
    latest: { ...d.latest, starred },
    messages: d.messages.map((m) => (m.starred === starred ? m : { ...m, starred })),
  }));
}

/** Liste satırındaki yıldız: yıldız kaldırılırken konuşmadaki tüm iletiler güncellenir. */
export async function toggleConversationStar(
  qc: QueryClient,
  api: Api,
  push: ToastPush,
  conv: ConversationSummary,
  starred: boolean,
): Promise<void> {
  let ids = [conv.latest.id];
  if (!starred) {
    const detail = await fetchConversationDetail(qc, api, conv.id);
    if (detail) ids = detail.messages.map((m) => m.id);
  }
  patchConvStar(qc, conv.id, starred);
  try {
    await api.setFlags(ids, { starred });
  } catch (err) {
    push({ message: `Yıldız güncellenemedi: ${errorMessage(err)}`, tone: 'error' });
  } finally {
    invalidateMail(qc);
  }
}

export async function starMessage(
  qc: QueryClient,
  api: Api,
  push: ToastPush,
  convId: string,
  messageId: string,
  starred: boolean,
): Promise<void> {
  const detail = qc.getQueryData<ConversationDetail>(['conversation', convId]);
  const nextStarred = detail
    ? detail.messages.some((m) => (m.id === messageId ? starred : m.starred))
    : starred;
  updateConversationDetail(qc, convId, (d) => {
    const messages = d.messages.map((m) => (m.id === messageId ? { ...m, starred } : m));
    return {
      ...d,
      messages,
      starred: messages.some((m) => m.starred),
      latest: d.latest.id === messageId ? { ...d.latest, starred } : d.latest,
    };
  });
  updateConvCaches(qc, (c) =>
    c.id === convId ? { ...c, starred: nextStarred, latest: { ...c.latest, starred: nextStarred } } : c,
  );
  try {
    await api.setFlags([messageId], { starred });
  } catch (err) {
    push({ message: `Yıldız güncellenemedi: ${errorMessage(err)}`, tone: 'error' });
  } finally {
    invalidateMail(qc);
  }
}

/** Okuma panosu bir konuşmayı açtığında okunmamış iletileri okundu işaretler. */
export async function markDetailRead(qc: QueryClient, api: Api, detail: ConversationDetail): Promise<void> {
  const unreadIds = detail.messages.filter((m) => m.unread).map((m) => m.id);
  if (unreadIds.length === 0) return;
  const idSet = new Set([detail.id]);
  updateConvCaches(qc, (c) =>
    idSet.has(c.id) ? { ...c, unreadCount: 0, latest: { ...c.latest, unread: false } } : c,
  );
  optimisticDetail(qc, idSet, 'read');
  try {
    await api.setFlags(unreadIds, { seen: true });
    void qc.invalidateQueries({ queryKey: ['folders'] });
  } catch {
    invalidateMail(qc);
  }
}
