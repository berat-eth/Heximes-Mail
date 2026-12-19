import type {
  PgpContactKey,
  PgpLookupResult,
  PgpOwnKey,
  Address,
  AttachmentMeta,
  ConversationDetail,
  ConversationSummary,
  CustomerProfile,
  DraftInput,
  Folder,
  MailServerSettings,
  MetaInfo,
  Page,
  SearchQuery,
  SendInput,
  SessionInfo,
  SessionListItem,
  UserSettings,
} from '@heximes/shared';

let csrfToken = '';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'İşlem tamamlanamadı. Lütfen tekrar deneyin.';
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'heximes-posta' };
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError('NETWORK', 'Sunucuya ulaşılamıyor. Bağlantınızı kontrol edip tekrar deneyin.', 0);
  }
  let data: unknown = null;
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401 && path !== '/auth/session' && path !== '/auth/login') {
      csrfToken = '';
      window.dispatchEvent(new Event('hp-unauthorized'));
    }
    throw new ApiError(e?.code ?? 'ERROR', e?.message ?? 'İşlem tamamlanamadı. Lütfen tekrar deneyin.', res.status);
  }
  return data as T;
}

export async function fetchSession(): Promise<SessionInfo | null> {
  try {
    const info = await request<SessionInfo>('GET', '/auth/session');
    setCsrfToken(info.csrfToken);
    return info;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      setCsrfToken('');
      return null;
    }
    throw err;
  }
}

function searchParams(query: SearchQuery): string {
  const p = new URLSearchParams();
  const put = (k: string, v: string | undefined) => {
    if (v !== undefined && v !== '') p.set(k, v);
  };
  put('q', query.q);
  put('from', query.from);
  put('subject', query.subject);
  put('body', query.body);
  put('after', query.after);
  put('before', query.before);
  if (query.hasAttachment) p.set('hasAttachment', '1');
  if (query.unread) p.set('unread', '1');
  if (query.folderId) p.set('folder', query.folderId);
  put('cursor', query.cursor ?? undefined);
  if (query.limit) p.set('limit', String(query.limit));
  return p.toString();
}

export const api = {
  meta: () => request<MetaInfo>('GET', '/meta'),
  login: async (email: string, password: string, server?: MailServerSettings): Promise<SessionInfo> => {
    const info = await request<SessionInfo>('POST', '/auth/login', { email, password, ...(server ? { server } : {}) });
    setCsrfToken(info.csrfToken);
    return info;
  },
  logout: () => request<{ ok: true }>('POST', '/auth/logout', {}),
  changePassword: async (currentPassword: string, newPassword: string, confirmPassword: string) => {
    const info = await request<SessionInfo>('POST', '/auth/change-password', {
      currentPassword,
      newPassword,
      confirmPassword,
    });
    setCsrfToken(info.csrfToken);
    return info;
  },
  folders: () => request<{ items: Folder[] }>('GET', '/folders'),
  conversations: (folder: string, cursor: string | null) =>
    request<Page<ConversationSummary>>(
      'GET',
      `/conversations?folder=${encodeURIComponent(folder)}&limit=40${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),
  conversation: (id: string) =>
    request<ConversationDetail>('GET', `/conversations/${encodeURIComponent(id)}`),
  message: (id: string) => request<import('@heximes/shared').MessageDetail>('GET', `/messages/${encodeURIComponent(id)}`),
  search: (query: SearchQuery) => request<Page<ConversationSummary>>('GET', `/search?${searchParams(query)}`),
  setFlags: (ids: string[], patch: { seen?: boolean; starred?: boolean }) =>
    request<{ ok: true }>('POST', '/messages/flags', { ids, ...patch }),
  move: (ids: string[], folderId: string) =>
    request<{ ok: true }>('POST', '/messages/move', { ids, folderId }),
  archive: (ids: string[]) => request<{ ok: true }>('POST', '/messages/archive', { ids }),
  trash: (ids: string[]) => request<{ ok: true }>('POST', '/messages/trash', { ids }),
  saveDraft: (draft: DraftInput) => request<{ id: string }>('POST', '/drafts', draft),
  deleteDraft: (id: string) => request<{ ok: true }>('DELETE', `/drafts/${encodeURIComponent(id)}`),
  send: (input: SendInput) =>
    request<{ id: string; sendAt: number; undoMs: number }>('POST', input.encrypted ? '/send-encrypted' : '/send', input),
  cancelSend: (id: string) => request<{ ok: true }>('POST', `/sends/${encodeURIComponent(id)}/cancel`, {}),
  contacts: (q: string) =>
    request<{ items: Address[] }>('GET', `/contacts?q=${encodeURIComponent(q)}`),
  customer: (email: string) =>
    request<{ customer: CustomerProfile | null }>('GET', `/customers/${encodeURIComponent(email)}`),
  settings: () => request<UserSettings>('GET', '/settings'),
  saveSettings: (settings: UserSettings) => request<UserSettings>('PUT', '/settings', settings),
  sessions: () => request<{ items: SessionListItem[] }>('GET', '/sessions'),
  revokeSession: (id: string) =>
    request<{ ok: true; current: boolean }>('DELETE', `/sessions/${encodeURIComponent(id)}`),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return request<AttachmentMeta>('POST', '/uploads', fd);
  },
  remoteImages: (messageId: string) =>
    request<{ items: { url: string; token: string }[] }>(
      'POST',
      `/messages/${encodeURIComponent(messageId)}/remote-images`,
      {},
    ),
  attachmentDownloadUrl: (messageId: string, attachmentId: string) =>
    `/api/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/download`,
  attachmentPreviewUrl: (messageId: string, attachmentId: string) =>
    `/api/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/preview`,
  mediaUrl: (token: string) => `/api/media/${encodeURIComponent(token)}`,
  // ---- uçtan uca şifreleme ----
  pgpKey: () => request<{ key: PgpOwnKey | null }>('GET', '/pgp/key'),
  savePgpKey: (publicKey: string, privateKey: string) =>
    request<{ key: PgpOwnKey }>('PUT', '/pgp/key', { publicKey, privateKey }),
  deletePgpKey: () => request<{ ok: true }>('DELETE', '/pgp/key'),
  pgpContacts: () => request<{ items: PgpContactKey[] }>('GET', '/pgp/contacts'),
  addPgpContact: (publicKey: string) => request<{ key: PgpContactKey }>('POST', '/pgp/contacts', { publicKey }),
  deletePgpContact: (fingerprint: string) =>
    request<{ ok: true }>('DELETE', `/pgp/contacts/${encodeURIComponent(fingerprint)}`),
  pgpLookup: (emails: string[]) => request<{ items: PgpLookupResult[] }>('POST', '/pgp/lookup', { emails }),
};
