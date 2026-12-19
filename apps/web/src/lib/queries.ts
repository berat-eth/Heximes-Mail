import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  ConversationSummary,
  CustomerProfile,
  Folder,
  MessageDetail,
  Page,
  SearchQuery,
  SessionInfo,
  SessionListItem,
  UserSettings,
} from '@heximes/shared';
import { api, fetchSession } from './api';

export const sessionQuery = {
  queryKey: ['session'] as const,
  queryFn: fetchSession,
  staleTime: Infinity,
  retry: false,
};

/** IDLE yalnız gelen kutusunu izler; diğer klasörler ve başka cihazlardaki değişiklikler için. */
const LIVE_REFRESH_MS = 45_000;

export function useFolders() {
  return useQuery({
    queryKey: ['folders'],
    queryFn: async () => (await api.folders()).items,
    staleTime: 10_000,
    // Canlı olaylara ek güvence: sekme görünürken düzenli yenile (arka planda durur).
    refetchInterval: LIVE_REFRESH_MS,
  });
}

export type ConvPages = InfiniteData<Page<ConversationSummary>, string | null>;

export function useConversations(folder: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['conversations', folder],
    queryFn: ({ pageParam }) => api.conversations(folder, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
    refetchInterval: enabled ? LIVE_REFRESH_MS : false,
  });
}

export function useSearchConversations(query: SearchQuery, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['search', query],
    queryFn: ({ pageParam }) => api.search({ ...query, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

export function useConversation(id: string | null) {
  return useQuery({
    queryKey: ['conversation', id],
    queryFn: () => api.conversation(id!),
    enabled: Boolean(id),
    retry: false,
    staleTime: 5_000,
  });
}

export function useSettings() {
  return useQuery<UserSettings>({ queryKey: ['settings'], queryFn: api.settings });
}

export function useSessions() {
  return useQuery<SessionListItem[]>({
    queryKey: ['sessions'],
    queryFn: async () => (await api.sessions()).items,
  });
}

export function useMeta() {
  return useQuery({ queryKey: ['meta'], queryFn: api.meta, staleTime: Infinity });
}

export function useCustomer(email: string | null) {
  return useQuery<CustomerProfile | null>({
    queryKey: ['customer', email],
    queryFn: async () => (await api.customer(email!)).customer,
    enabled: Boolean(email),
    staleTime: 30_000,
    retry: false,
  });
}

export function useContacts(query: string, enabled: boolean) {
  return useQuery({
    queryKey: ['contacts', query],
    queryFn: async () => (await api.contacts(query)).items,
    enabled,
    staleTime: 60_000,
  });
}

export function sessionInfoFromCache(qc: QueryClient): SessionInfo | null | undefined {
  return qc.getQueryData<SessionInfo | null>(['session']);
}

export type ConvUpdater = (c: ConversationSummary) => ConversationSummary | null;

/** Konuşma önbelleklerini (klasör listeleri ve arama sonuçları) yerinde günceller. */
export function updateConvCaches(qc: QueryClient, updater: ConvUpdater, onlyIds?: Set<string>): void {
  const patchPages = (data: ConvPages | undefined): ConvPages | undefined => {
    if (!data) return data;
    return {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items
          .map((c) => (onlyIds && !onlyIds.has(c.id) ? c : updater(c)))
          .filter((c): c is ConversationSummary => c !== null),
      })),
    };
  };
  qc.setQueriesData<ConvPages>({ queryKey: ['conversations'] }, patchPages);
  qc.setQueriesData<ConvPages>({ queryKey: ['search'] }, patchPages);
}

export function updateConversationDetail(
  qc: QueryClient,
  id: string,
  updater: (d: import('@heximes/shared').ConversationDetail) => import('@heximes/shared').ConversationDetail,
): void {
  qc.setQueryData<import('@heximes/shared').ConversationDetail>(['conversation', id], (old) => {
    if (!old) return old;
    return updater(old);
  });
}

export function patchMessageDetail(
  qc: QueryClient,
  messageId: string,
  patch: Partial<Pick<MessageDetail, 'unread' | 'starred'>>,
): void {
  qc.setQueriesData<import('@heximes/shared').ConversationDetail>(
    { queryKey: ['conversation'] },
    (old) => {
      if (!old) return old;
      let changed = false;
      const messages = old.messages.map((m) => {
        if (m.id !== messageId) return m;
        changed = true;
        return { ...m, ...patch };
      });
      return changed ? { ...old, messages } : old;
    },
  );
}

export function invalidateMail(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ['folders'] });
  void qc.invalidateQueries({ queryKey: ['conversations'] });
  void qc.invalidateQueries({ queryKey: ['search'] });
  void qc.invalidateQueries({ queryKey: ['conversation'] });
}

export function folderById(folders: Folder[] | undefined, id: string): Folder | undefined {
  return folders?.find((f) => f.id === id);
}

export function hasSearchFilters(params: MailSearch): boolean {
  return Boolean(
    params.q ||
      params.from ||
      params.subject ||
      params.body ||
      params.after ||
      params.before ||
      params.hasAttachment ||
      params.unread,
  );
}

export function searchFiltersFromParams(params: MailSearch): SearchQuery | null {
  if (!hasSearchFilters(params)) return null;
  return {
    q: params.q || undefined,
    from: params.from || undefined,
    subject: params.subject || undefined,
    body: params.body || undefined,
    after: params.after || undefined,
    before: params.before || undefined,
    hasAttachment: params.hasAttachment ? true : undefined,
    unread: params.unread ? true : undefined,
    folderId: params.searchFolder || 'all',
    limit: 30,
  };
}

export interface MailSearch {
  folder?: string;
  mesaj?: string;
  m?: string;
  q?: string;
  from?: string;
  subject?: string;
  body?: string;
  after?: string;
  before?: string;
  hasAttachment?: boolean;
  unread?: boolean;
  searchFolder?: string;
}

export interface ComposeSearch {
  mode?: 'new' | 'reply' | 'replyAll' | 'forward';
  replyTo?: string;
  draftId?: string;
  from?: string;
}

export function sessionQueryKey() {
  return ['session'] as const;
}
