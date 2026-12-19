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

async function request<T>(method: string, path: string, body?: unknown, accountId?: string | null): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'heximes-posta' };
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  // Her hesaba özgü istek hesabını adıyla bildirir; sunucu belirsiz istekte asla başka hesaba düşmez.
  if (accountId) headers['x-hp-account'] = accountId;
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
    // 401 tüm oturumun bittiği anlamına gelir (hatalı şifre girişi hariç).
    if (res.status === 401 && path !== '/auth/session' && e?.code !== 'INVALID_CREDENTIALS') {
      window.dispatchEvent(new Event('hp-unauthorized'));
    }
    // Yalnız bu hesap oturumdan düştü: diğer hesaplar etkilenmez.
    if (res.status === 403 && (e?.code === 'ACCOUNT_NOT_IN_SESSION' || e?.code === 'ACCOUNT_EXPIRED')) {
      window.dispatchEvent(new CustomEvent('hp-account-lost', { detail: { accountId } }));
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

/** Oturum düzeyi çağrılar: hesap belirtilmez. */
export const sessionApi = {
  meta: () => request<MetaInfo>('GET', '/meta'),
  login: async (email: string, password: string, server?: MailServerSettings): Promise<SessionInfo> => {
    const info = await request<SessionInfo>('POST', '/auth/login', { email, password, ...(server ? { server } : {}) });
    setCsrfToken(info.csrfToken);
    return info;
  },
  /** Oturuma hesap ekler; sunucu oturum anahtarını yeniler, yeni CSRF belirteci gelir. */
  addAccount: async (email: string, password: string, server?: MailServerSettings): Promise<SessionInfo> => {
    const info = await request<SessionInfo>('POST', '/accounts', { email, password, ...(server ? { server } : {}) });
    setCsrfToken(info.csrfToken);
    return info;
  },
  removeAccount: (id: string) =>
    request<{ ok: true; ended: boolean }>('DELETE', `/accounts/${encodeURIComponent(id)}`),
  logout: () => request<{ ok: true }>('POST', '/auth/logout', {}),
};

/** Tek bir hesaba bağlı API: her istek o hesabın kimliğini taşır. */
export function createApi(accountId: string) {
  const r = <T,>(method: string, path: string, body?: unknown) => request<T>(method, path, body, accountId);
  const withAccount = (url: string) => `${url}${url.includes('?') ? '&' : '?'}hesap=${encodeURIComponent(accountId)}`;
  return {
    accountId,
    changePassword: async (currentPassword: string, newPassword: string, confirmPassword: string) => {
      const info = await r<SessionInfo>('POST', '/auth/change-password', {
        currentPassword,
        newPassword,
        confirmPassword,
      });
      setCsrfToken(info.csrfToken);
      return info;
    },

    folders: () => r<{ items: Folder[] }>('GET', '/folders'),
    conversations: (folder: string, cursor: string | null) =>
      r<Page<ConversationSummary>>(
        'GET',
        `/conversations?folder=${encodeURIComponent(folder)}&limit=40${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      ),
    conversation: (id: string) =>
      r<ConversationDetail>('GET', `/conversations/${encodeURIComponent(id)}`),
    message: (id: string) => r<import('@heximes/shared').MessageDetail>('GET', `/messages/${encodeURIComponent(id)}`),
    search: (query: SearchQuery) => r<Page<ConversationSummary>>('GET', `/search?${searchParams(query)}`),
    setFlags: (ids: string[], patch: { seen?: boolean; starred?: boolean }) =>
      r<{ ok: true }>('POST', '/messages/flags', { ids, ...patch }),
    move: (ids: string[], folderId: string) =>
      r<{ ok: true }>('POST', '/messages/move', { ids, folderId }),
    archive: (ids: string[]) => r<{ ok: true }>('POST', '/messages/archive', { ids }),
    trash: (ids: string[]) => r<{ ok: true }>('POST', '/messages/trash', { ids }),
    saveDraft: (draft: DraftInput) => r<{ id: string }>('POST', '/drafts', draft),
    deleteDraft: (id: string) => r<{ ok: true }>('DELETE', `/drafts/${encodeURIComponent(id)}`),
    send: (input: SendInput) =>
      r<{ id: string; sendAt: number; undoMs: number }>('POST', input.encrypted ? '/send-encrypted' : '/send', input),
    cancelSend: (id: string) => r<{ ok: true }>('POST', `/sends/${encodeURIComponent(id)}/cancel`, {}),
    contacts: (q: string) =>
      r<{ items: Address[] }>('GET', `/contacts?q=${encodeURIComponent(q)}`),
    customer: (email: string) =>
      r<{ customer: CustomerProfile | null }>('GET', `/customers/${encodeURIComponent(email)}`),
    settings: () => r<UserSettings>('GET', '/settings'),
    saveSettings: (settings: UserSettings) => r<UserSettings>('PUT', '/settings', settings),
    sessions: () => r<{ items: SessionListItem[] }>('GET', '/sessions'),
    revokeSession: (id: string) =>
      r<{ ok: true; current: boolean; ended: boolean }>('DELETE', `/sessions/${encodeURIComponent(id)}`),
    upload: (file: File) => {
      const fd = new FormData();
      fd.append('file', file, file.name);
      return r<AttachmentMeta>('POST', '/uploads', fd);
    },
    remoteImages: (messageId: string) =>
      r<{ items: { url: string; token: string }[] }>(
        'POST',
        `/messages/${encodeURIComponent(messageId)}/remote-images`,
        {},
      ),
    attachmentDownloadUrl: (messageId: string, attachmentId: string) =>
      withAccount(`/api/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/download`),
    attachmentPreviewUrl: (messageId: string, attachmentId: string) =>
      withAccount(`/api/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/preview`),
    mediaUrl: (token: string) => withAccount(`/api/media/${encodeURIComponent(token)}`),
    // ---- uçtan uca şifreleme ----
    pgpKey: () => r<{ key: PgpOwnKey | null }>('GET', '/pgp/key'),
    savePgpKey: (publicKey: string, privateKey: string) =>
      r<{ key: PgpOwnKey }>('PUT', '/pgp/key', { publicKey, privateKey }),
    deletePgpKey: () => r<{ ok: true }>('DELETE', '/pgp/key'),
    pgpContacts: () => r<{ items: PgpContactKey[] }>('GET', '/pgp/contacts'),
    addPgpContact: (publicKey: string) => r<{ key: PgpContactKey }>('POST', '/pgp/contacts', { publicKey }),
    deletePgpContact: (fingerprint: string) =>
      r<{ ok: true }>('DELETE', `/pgp/contacts/${encodeURIComponent(fingerprint)}`),
    pgpLookup: (emails: string[]) => r<{ items: PgpLookupResult[] }>('POST', '/pgp/lookup', { emails }),
  };
}

export type Api = ReturnType<typeof createApi>;
