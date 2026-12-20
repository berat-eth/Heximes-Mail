import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Inbox, RefreshCw, TriangleAlert } from 'lucide-react';
import { defaultAccountColor, mergeInboxes, type ConversationSummary, type SessionAccount } from '@heximes/shared';
import { getApi, useAccountSummaries, useAccounts } from '../lib/accounts';
import { errorMessage } from '../lib/api';
import { formatListDate, senderName } from '../lib/format';
import { useGo } from '../lib/nav';
import { AccountDot, EmptyState, LabelChip, SkeletonRows, Spinner } from './ui';
import { rowFromLabel } from './ConversationList';

interface AccountInbox {
  items: ConversationSummary[];
  cursor: string | null;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
}

const EMPTY: AccountInbox = { items: [], cursor: null, hasMore: false, loading: true, error: null };
const REFRESH_MS = 45_000;

/**
 * Her hesabın gelen kutusunu kendi imleciyle çeker; birleştirme tarayıcıda yapılır.
 * Veri bu bileşende tutulur, hesap önbelleklerine (QueryClient) yazılmaz.
 */
function useUnifiedInbox(accounts: SessionAccount[]) {
  const [state, setState] = useState<Record<string, AccountInbox>>({});
  const idKey = accounts.map((a) => a.id).join(',');
  const stateRef = useRef(state);
  stateRef.current = state;

  const patch = useCallback((id: string, next: Partial<AccountInbox>) => {
    setState((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY), ...next } }));
  }, []);

  /** Bir hesabın gelen kutusunun ilk sayfasını (yenileme) ya da bir sonraki sayfasını yükler. */
  const load = useCallback(
    async (id: string, more: boolean) => {
      const api = getApi(id);
      const prev = stateRef.current[id];
      if (more && (!prev || !prev.hasMore || prev.loading)) return;
      patch(id, { loading: true, error: null });
      try {
        const page = await api.conversations('inbox', more ? (prev?.cursor ?? null) : null);
        setState((cur) => {
          const old = cur[id] ?? EMPTY;
          const [first, second] = more ? [old.items, page.items] : [page.items, old.items];
          const known = new Set(first.map((c) => c.id));
          const last = page.items[page.items.length - 1];
          // Yenilemede, kaydırılarak yüklenmiş eski sayfalar listede kalır.
          const rest = second.filter((c) => !known.has(c.id) && (more || (page.nextCursor !== null && last && Date.parse(c.latestDate) < Date.parse(last.latestDate))));
          const cursor = !more && rest.length > 0 ? old.cursor : page.nextCursor;
          return { ...cur, [id]: { items: [...first, ...rest], cursor, hasMore: cursor !== null, loading: false, error: null } };
        });
      } catch (err) {
        // Bir hesap hata verirse yalnız o hesap için uyarı gösterilir; diğerleri etkilenmez.
        patch(id, { loading: false, error: errorMessage(err) });
      }
    },
    [patch],
  );

  useEffect(() => {
    const ids = idKey ? idKey.split(',') : [];
    setState((prev) => Object.fromEntries(ids.map((id) => [id, prev[id] ?? EMPTY])));
    for (const id of ids) void load(id, false);
    const timer = window.setInterval(() => {
      for (const id of ids) if (!stateRef.current[id]?.loading) void load(id, false);
    }, REFRESH_MS);
    const onChanged = (ev: Event) => {
      const id = (ev as CustomEvent<{ accountId: string }>).detail?.accountId;
      if (id && ids.includes(id)) void load(id, false);
    };
    window.addEventListener('hp-mail-changed', onChanged);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('hp-mail-changed', onChanged);
    };
  }, [idKey, load]);

  return { state, load };
}

/** Tüm hesapların gelen kutuları tek listede; ilk sürümde toplu işlem yoktur. */
export function UnifiedInbox() {
  const { accounts, setActive } = useAccounts();
  const go = useGo();
  const usable = useMemo(() => accounts.filter((a) => !a.mustChangePassword), [accounts]);
  const summaries = useAccountSummaries(accounts);
  const { state, load } = useUnifiedInbox(usable);

  const merged = useMemo(
    () =>
      mergeInboxes(
        usable.map((a) => {
          const s = state[a.id];
          return { accountId: a.id, items: s?.items ?? [], hasMore: Boolean(s?.hasMore) && !s?.error };
        }),
      ),
    [usable, state],
  );
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const loadingFirst = usable.some((a) => (state[a.id] ?? EMPTY).loading && (state[a.id]?.items.length ?? 0) === 0 && !state[a.id]?.error);
  const loadingMore = usable.some((a) => state[a.id]?.loading);
  const failed = usable.filter((a) => state[a.id]?.error);

  const loadMore = () => {
    for (const id of merged.needMore) void load(id, true);
  };

  const open = (accountId: string, conv: ConversationSummary) => {
    setActive(accountId);
    go.toMail({ folder: 'inbox', mesaj: conv.id });
  };

  return (
    <div className="workspace">
      <div className="list-pane list-wide">
        <div className="list-toolbar" role="toolbar" aria-label="Liste işlemleri">
          <h2 className="toolbar-title">
            <span>Tüm gelen kutuları</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            title="Yenile"
            aria-label="Tüm gelen kutularını yenile"
            onClick={() => usable.forEach((a) => void load(a.id, false))}
          >
            <RefreshCw size={15} aria-hidden="true" className={loadingMore ? 'spinner' : undefined} />
          </button>
        </div>
        {failed.map((a) => (
          <div className="acct-note" role="status" key={a.id}>
            <TriangleAlert size={14} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0 }}>{a.email} gelen kutusu yüklenemedi. Diğer hesaplar gösteriliyor.</span>
            <button type="button" className="btn btn-sm" onClick={() => void load(a.id, false)}>
              Tekrar dene
            </button>
          </div>
        ))}
        <div className="list-scroll" onScroll={(e) => {
          const el = e.currentTarget;
          if (merged.needMore.length > 0 && !loadingMore && el.scrollTop + el.clientHeight >= el.scrollHeight - 260) loadMore();
        }}>
          {loadingFirst ? (
            <SkeletonRows count={8} />
          ) : merged.items.length === 0 ? (
            <EmptyState icon={<Inbox size={22} />} title="Gelen kutuları boş" text="Hesaplarınıza yeni posta geldiğinde burada görünür." />
          ) : (
            <>
              {merged.items.map(({ accountId, item }) => {
                const account = byId.get(accountId);
                if (!account) return null;
                const unread = item.unreadCount > 0 || item.latest.unread;
                const color = summaries.get(accountId)?.color ?? defaultAccountColor(accountId);
                const from = rowFromLabel(item, account.email);
                return (
                  <div
                    key={`${accountId}:${item.id}`}
                    className={`mail-row${unread ? ' unread' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${account.email}: ${from}, ${item.subject || 'Konu yok'}`}
                    onClick={() => open(accountId, item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        open(accountId, item);
                      }
                    }}
                  >
                    <div className="row-main">
                      <div className="row-top">
                        <span className="row-from">{from || senderName(item.latest.from)}</span>
                        <span className="row-date">{formatListDate(item.latestDate)}</span>
                      </div>
                      <div className="row-subject">
                        <LabelChip conv={item} />
                        {item.subject || '(Konu yok)'}
                      </div>
                      <div className="row-preview acct-tag">
                        <AccountDot color={color} name={account.email} size="sm" />
                        <span>{account.email}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
              {merged.needMore.length > 0 ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: 12 }}>
                  <button type="button" className="btn btn-sm" onClick={loadMore} disabled={loadingMore}>
                    {loadingMore ? <Spinner size={14} /> : null}
                    Daha fazla göster
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
