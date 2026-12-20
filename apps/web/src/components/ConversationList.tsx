import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Archive,
  ChevronDown,
  Folder as FolderIcon,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Star,
  StarOff,
  Trash2,
  X,
} from 'lucide-react';
import {
  STARRED_FOLDER_ID,
  labelOfFolder,
  type ConversationSummary,
  type Folder,
  type MessageSummary,
} from '@heximes/shared';
import { useApi } from '../lib/accounts';
import { applyBulk, toggleConversationStar, type BulkAction, type ToastPush } from '../lib/bulk';
import { senderName, formatListDate } from '../lib/format';
import { useGo } from '../lib/nav';
import { usePrefs, type Density } from '../lib/prefs';
import { useFolders, type MailSearch } from '../lib/queries';
import { useToast } from '../lib/toast';
import { Avatar, EmptyState, LabelChip, ErrorBanner, MenuButton, SkeletonRows, Spinner } from './ui';

type SelectFilter = 'all' | 'none' | 'read' | 'unread' | 'starred' | 'unstarred';
const SELECT_FILTERS: { key: SelectFilter; label: string }[] = [
  { key: 'all', label: 'Tümü' },
  { key: 'none', label: 'Hiçbiri' },
  { key: 'read', label: 'Okunmuş' },
  { key: 'unread', label: 'Okunmamış' },
  { key: 'starred', label: 'Yıldızlı' },
  { key: 'unstarred', label: 'Yıldızsız' },
];

const ROW_HEIGHT: Record<Density, number> = { rahat: 78, normal: 66, siki: 52 };
/** Geniş (tek satırlı) liste satır yükseklikleri. */
const WIDE_ROW_HEIGHT: Record<Density, number> = { rahat: 48, normal: 40, siki: 34 };

function recipientLine(m: MessageSummary): string {
  const list = m.to.map((a) => a.name.trim() || a.email).filter(Boolean);
  return list.length > 0 ? `Kime: ${list.join(', ')}` : 'Kime: (Alıcı yok)';
}

export function rowFromLabel(conv: ConversationSummary, selfEmail: string): string {
  const latest = conv.latest;
  if (latest.isDraft) return recipientLine(latest);
  if (selfEmail && latest.from.email === selfEmail) return recipientLine(latest);
  return senderName(latest.from);
}

interface VirtualRowsProps {
  items: ConversationSummary[];
  rowH: number;
  selfEmail: string;
  activeId: string | null;
  selected: Set<string>;
  onToggleSelect: (index: number, shift: boolean) => void;
  onOpen: (conv: ConversationSummary) => void;
  onToggleStar: (conv: ConversationSummary) => void;
  /** Tek satırlı geniş liste (masaüstü/tablet). */
  wide: boolean;
  onQuickAction: (conv: ConversationSummary, action: 'archive' | 'trash' | 'read' | 'unread') => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
}

function VirtualRows({
  items,
  rowH,
  selfEmail,
  activeId,
  selected,
  onToggleSelect,
  onOpen,
  onToggleStar,
  wide,
  onQuickAction,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
}: VirtualRowsProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowH,
    overscan: 6,
    getItemKey: (index) => items[index]?.id ?? index,
  });

  return (
    <div
      className="list-scroll"
      ref={parentRef}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (hasNextPage && !isFetchingNextPage && el.scrollTop + el.clientHeight >= el.scrollHeight - 260) {
          onLoadMore();
        }
      }}
    >
      <div className="vlist-inner" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((vi) => {
          const conv = items[vi.index]!;
          const latest = conv.latest;
          const unread = conv.unreadCount > 0 || latest.unread;
          const isSelected = selected.has(conv.id);
          const isActive = activeId === conv.id;
          const fromLabel = rowFromLabel(conv, selfEmail);
          const avatarName = selfEmail && latest.from.email === selfEmail ? (latest.to[0]?.name || latest.to[0]?.email || '?') : senderName(latest.from);
          if (wide) {
            const open = () => onOpen(conv);
            const stop = (fn: () => void) => (e: React.MouseEvent) => {
              e.stopPropagation();
              fn();
            };
            return (
              <div
                key={conv.id}
                className="vlist-row"
                data-index={vi.index}
                style={{ transform: `translateY(${vi.start}px)`, height: rowH }}
              >
                <div
                  className={`gm-row${unread ? ' unread' : ''}${isSelected ? ' selected' : ''}${isActive ? ' active' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${unread ? 'Okunmamış, ' : ''}${fromLabel}, ${conv.subject || 'Konu yok'}`}
                  onClick={open}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      open();
                    }
                  }}
                >
                  <input
                    type="checkbox"
                    className="row-check"
                    checked={isSelected}
                    aria-label={isSelected ? 'Seçimi kaldır' : 'Konuşmayı seç'}
                    onChange={() => undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect(vi.index, e.shiftKey);
                    }}
                  />
                  <button
                    type="button"
                    className={`star-btn${conv.starred ? ' on' : ''}`}
                    aria-label={conv.starred ? 'Yıldızı kaldır' : 'Yıldızla'}
                    aria-pressed={conv.starred}
                    title={conv.starred ? 'Yıldızı kaldır' : 'Yıldızla'}
                    onClick={stop(() => onToggleStar(conv))}
                  >
                    <Star size={16} fill={conv.starred ? 'currentColor' : 'none'} aria-hidden="true" />
                  </button>
                  <span className="gm-from">
                    <span className="gm-from-text">{fromLabel}</span>
                    {conv.messageCount > 1 ? <span className="gm-count">{conv.messageCount}</span> : null}
                  </span>
                  <span className="gm-text">
                    <span className="gm-subject">
                      {latest.isDraft ? <span className="gm-draft">Taslak</span> : null}
                      <LabelChip conv={conv} />
                      {conv.subject || '(Konu yok)'}
                    </span>
                    {latest.preview ? <span className="gm-preview"> – {latest.preview}</span> : null}
                  </span>
                  {conv.hasAttachments ? (
                    <span className="gm-attach" title="Ek içeriyor">
                      <Paperclip size={14} aria-hidden="true" />
                      <span className="sr-only">Ek içeriyor</span>
                    </span>
                  ) : null}
                  <span className="gm-date">{formatListDate(conv.latestDate)}</span>
                  <span className="gm-actions">
                    <button type="button" className="icon-btn sm" title="Arşivle" aria-label="Arşivle" onClick={stop(() => onQuickAction(conv, 'archive'))}>
                      <Archive size={16} aria-hidden="true" />
                    </button>
                    <button type="button" className="icon-btn sm" title="Sil" aria-label="Sil" onClick={stop(() => onQuickAction(conv, 'trash'))}>
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn sm"
                      title={unread ? 'Okundu olarak işaretle' : 'Okunmadı olarak işaretle'}
                      aria-label={unread ? 'Okundu olarak işaretle' : 'Okunmadı olarak işaretle'}
                      onClick={stop(() => onQuickAction(conv, unread ? 'read' : 'unread'))}
                    >
                      {unread ? <MailOpen size={16} aria-hidden="true" /> : <Mail size={16} aria-hidden="true" />}
                    </button>
                  </span>
                </div>
              </div>
            );
          }
          return (
            <div
              key={conv.id}
              className="vlist-row"
              data-index={vi.index}
              style={{ transform: `translateY(${vi.start}px)`, height: rowH }}
            >
              <div
                className={`mail-row${unread ? ' unread' : ''}${isSelected ? ' selected' : ''}${isActive ? ' active' : ''}`}
              >
                <input
                  type="checkbox"
                  className="row-check"
                  checked={isSelected}
                  aria-label={isSelected ? 'Seçimi kaldır' : 'Konuşmayı seç'}
                  onChange={() => undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSelect(vi.index, e.shiftKey);
                  }}
                />
                <Avatar name={avatarName} />
                <div
                  className="row-main"
                  role="button"
                  tabIndex={0}
                  aria-current={isActive ? 'true' : undefined}
                  aria-label={`${conv.subject || 'Konu yok'}, ${fromLabel}`}
                  onClick={() => onOpen(conv)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpen(conv);
                    }
                  }}
                >
                  <div className="row-top">
                    <span className="row-from">{fromLabel}</span>
                    {conv.messageCount > 1 ? (
                      <span className="row-count" title={`${conv.messageCount} ileti`}>
                        {conv.messageCount}
                      </span>
                    ) : null}
                    {conv.hasAttachments ? (
                      <span className="row-meta" title="Ek içeriyor">
                        <Paperclip size={12} aria-hidden="true" />
                        <span className="sr-only">Ek içeriyor</span>
                      </span>
                    ) : null}
                    <span className="row-date">{formatListDate(conv.latestDate)}</span>
                  </div>
                  <div className="row-subject">
                    {latest.isDraft ? 'Taslak: ' : ''}
                    <LabelChip conv={conv} />
                    {conv.subject || '(Konu yok)'}
                  </div>
                  <div className="row-preview">{latest.preview || '\u00a0'}</div>
                </div>
                <div className="row-flags">
                  <button
                    type="button"
                    className={`star-btn${conv.starred ? ' on' : ''}`}
                    aria-label={conv.starred ? 'Yıldızı kaldır' : 'Yıldızla'}
                    aria-pressed={conv.starred}
                    title={conv.starred ? 'Yıldızı kaldır' : 'Yıldızla'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleStar(conv);
                    }}
                  >
                    <Star size={15} fill={conv.starred ? 'currentColor' : 'none'} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SearchFilters({
  search,
  folders,
  onApply,
}: {
  search: MailSearch;
  folders: Folder[];
  onApply: (patch: Partial<MailSearch>) => void;
}) {
  const [from, setFrom] = useState(search.from ?? '');
  const [subject, setSubject] = useState(search.subject ?? '');
  const [body, setBody] = useState(search.body ?? '');
  const [after, setAfter] = useState(search.after ?? '');
  const [before, setBefore] = useState(search.before ?? '');
  const [folder, setFolder] = useState(search.searchFolder ?? 'all');
  const [hasAttachment, setHasAttachment] = useState(Boolean(search.hasAttachment));
  const [unread, setUnread] = useState(Boolean(search.unread));
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (after && before && after > before) {
      setError('Başlangıç tarihi bitiş tarihinden sonra olamaz.');
      return;
    }
    setError(null);
    onApply({
      from: from.trim() || undefined,
      subject: subject.trim() || undefined,
      body: body.trim() || undefined,
      after: after || undefined,
      before: before || undefined,
      searchFolder: folder === 'all' ? undefined : folder,
      hasAttachment: hasAttachment ? true : undefined,
      unread: unread ? true : undefined,
      mesaj: undefined,
      m: undefined,
    });
  };

  return (
    <form className="filters-panel" onSubmit={submit} aria-label="Gelişmiş arama filtreleri">
      <div className="filters-grid">
        <div>
          <label className="form-label" htmlFor="f-from">
            Kimden
          </label>
          <input id="f-from" className="field" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="ad veya e-posta" autoComplete="off" />
        </div>
        <div>
          <label className="form-label" htmlFor="f-subject">
            Konu
          </label>
          <input id="f-subject" className="field" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="konu içinde" autoComplete="off" />
        </div>
        <div>
          <label className="form-label" htmlFor="f-body">
            İçerik
          </label>
          <input id="f-body" className="field" value={body} onChange={(e) => setBody(e.target.value)} placeholder="ileti metninde" autoComplete="off" />
        </div>
        <div>
          <label className="form-label" htmlFor="f-after">
            Başlangıç tarihi
          </label>
          <input id="f-after" className="field" type="date" value={after} onChange={(e) => setAfter(e.target.value)} />
        </div>
        <div>
          <label className="form-label" htmlFor="f-before">
            Bitiş tarihi
          </label>
          <input id="f-before" className="field" type="date" value={before} onChange={(e) => setBefore(e.target.value)} />
        </div>
        <div>
          <label className="form-label" htmlFor="f-folder">
            Klasör
          </label>
          <select id="f-folder" className="field" value={folder} onChange={(e) => setFolder(e.target.value)}>
            <option value="all">Tüm klasörler</option>
            {folders
              .filter((f) => f.id !== STARRED_FOLDER_ID && f.kind !== 'starred' && f.kind !== 'label')
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        </div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <label className="check-row">
          <input type="checkbox" checked={hasAttachment} onChange={(e) => setHasAttachment(e.target.checked)} />
          Ek içerenler
        </label>
        <label className="check-row">
          <input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} />
          Okunmamışlar
        </label>
      </div>
      {error ? <div className="error-text" role="alert" style={{ marginTop: 8 }}>{error}</div> : null}
      <div className="filter-actions">
        <button type="submit" className="btn btn-primary btn-sm">
          Filtreleri uygula
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setFrom('');
            setSubject('');
            setBody('');
            setAfter('');
            setBefore('');
            setFolder('all');
            setHasAttachment(false);
            setUnread(false);
            setError(null);
            onApply({
              from: undefined,
              subject: undefined,
              body: undefined,
              after: undefined,
              before: undefined,
              searchFolder: undefined,
              hasAttachment: undefined,
              unread: undefined,
              mesaj: undefined,
              m: undefined,
            });
          }}
        >
          Filtreleri temizle
        </button>
      </div>
    </form>
  );
}

export interface ConversationListProps {
  mode: 'folder' | 'search';
  folderId: string;
  folderName: string;
  search: MailSearch;
  items: ConversationSummary[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  activeId: string | null;
  selfEmail: string;
  onOpen: (conv: ConversationSummary) => void;
  onCloseActive: (convIds: Set<string>) => void;
  onRefresh: () => void;
  onClearSearch: () => void;
  onApplyFilters: (patch: Partial<MailSearch>) => void;
  /** Gmail düzeni: tek satırlı, tam genişlikte liste. */
  wide?: boolean;
}

export function ConversationList({
  mode,
  folderId,
  folderName,
  search,
  items,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  activeId,
  selfEmail,
  onOpen,
  onCloseActive,
  onRefresh,
  onClearSearch,
  onApplyFilters,
  wide = false,
}: ConversationListProps) {
  const { prefs } = usePrefs();
  const qc = useQueryClient();
  const api = useApi();
  const toast = useToast();
  const go = useGo();
  const { data: folders } = useFolders();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastIndexRef = useRef<number | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const rowH = (wide ? WIDE_ROW_HEIGHT : ROW_HEIGHT)[prefs.density];

  const allSelected = items.length > 0 && items.every((c) => selected.has(c.id));
  const hasAdvanced = Boolean(
    search.from ||
      search.subject ||
      search.body ||
      search.after ||
      search.before ||
      search.hasAttachment ||
      search.unread ||
      search.searchFolder,
  );

  const toggleSelect = (index: number, shift: boolean) => {
    const conv = items[index];
    if (!conv) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (shift && lastIndexRef.current !== null) {
        const a = Math.min(lastIndexRef.current, index);
        const b = Math.max(lastIndexRef.current, index);
        for (let i = a; i <= b; i += 1) {
          const c = items[i];
          if (c) next.add(c.id);
        }
      } else if (next.has(conv.id)) {
        next.delete(conv.id);
      } else {
        next.add(conv.id);
      }
      return next;
    });
    lastIndexRef.current = index;
  };

  const toggleStar = (conv: ConversationSummary) => {
    void toggleConversationStar(qc, api, toast.push as ToastPush, conv, !conv.starred);
  };

  const runBulk = async (action: BulkAction, targetFolderId?: string) => {
    const convs = items.filter((c) => selected.has(c.id));
    if (convs.length === 0) return;
    setSelected(new Set());
    await applyBulk(qc, api, toast.push as ToastPush, action, convs, folderId, targetFolderId);
    if (action === 'archive' || action === 'trash' || action === 'move') {
      onCloseActive(new Set(convs.map((c) => c.id)));
    }
  };

  const quickAction = (conv: ConversationSummary, action: 'archive' | 'trash' | 'read' | 'unread') => {
    void applyBulk(qc, api, toast.push as ToastPush, action, [conv], folderId).then(() => {
      if (action === 'archive' || action === 'trash') onCloseActive(new Set([conv.id]));
    });
  };

  const moveTargets = useMemo(
    () =>
      (folders ?? []).filter(
        (f) =>
          f.id !== folderId &&
          f.id !== STARRED_FOLDER_ID &&
          !(f.id === 'inbox' && labelOfFolder(folderId)) &&
          (f.kind === 'inbox' || f.kind === 'archive' || f.kind === 'custom'),
      ),
    [folders, folderId],
  );

  const showBulk = mode === 'folder' && selected.size > 0 && items.length > 0;

  const selectBy = (key: SelectFilter) => {
    const pick = (c: ConversationSummary) => {
      const unread = c.unreadCount > 0 || c.latest.unread;
      switch (key) {
        case 'all':
          return true;
        case 'none':
          return false;
        case 'read':
          return !unread;
        case 'unread':
          return unread;
        case 'starred':
          return c.starred;
        case 'unstarred':
          return !c.starred;
      }
    };
    setSelected(new Set(items.filter(pick).map((c) => c.id)));
  };

  // Esc seçimi temizler; liste görünürken Ctrl/Cmd+A yüklenen tüm postaları seçer.
  useEffect(() => {
    if (mode !== 'folder') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('.compose-drawer, .dialog-backdrop')) return;
      if (e.key === 'Escape' && selected.size > 0) setSelected(new Set());
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && items.length > 0) {
        e.preventDefault();
        setSelected(new Set(items.map((c) => c.id)));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mode, items, selected.size]);

  return (
    <>
      {mode === 'search' ? (
        <div className="list-toolbar">
          <>
            <h2 className="toolbar-title">
              <span title={search.q ? `Arama: ${search.q}` : 'Arama'}>
                {search.q ? `Arama: “${search.q}”` : 'Arama sonuçları'}
              </span>
            </h2>
            <button
              type="button"
              className={`btn btn-sm btn-ghost${filtersOpen || hasAdvanced ? ' active' : ''}`}
              onClick={() => setFiltersOpen((o) => !o)}
              aria-expanded={filtersOpen}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              Filtreler
              {hasAdvanced ? <span className="badge">•</span> : null}
            </button>
            <button type="button" className="icon-btn" title="Sonuçları yenile" aria-label="Sonuçları yenile" onClick={onRefresh}>
              <RefreshCw size={15} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" title="Aramayı kapat" aria-label="Aramayı kapat" onClick={onClearSearch}>
              <X size={16} aria-hidden="true" />
            </button>
          </>
        </div>
      ) : (
        <div className={`list-toolbar gm-toolbar${showBulk ? ' has-selection' : ''}`} role="toolbar" aria-label="Liste işlemleri">
          <span className="sel-control">
            <input
              type="checkbox"
              className="sel-master"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = selected.size > 0 && !allSelected;
              }}
              disabled={items.length === 0}
              aria-label={allSelected ? 'Seçimi kaldır' : 'Tümünü seç'}
              title={allSelected ? 'Seçimi kaldır' : 'Tümünü seç'}
              onChange={() => {
                if (selected.size > 0) setSelected(new Set());
                else setSelected(new Set(items.map((c) => c.id)));
              }}
            />
            <MenuButton
              title="Seçim seçenekleri"
              triggerClass="icon-btn sel-caret"
              align="left"
              disabled={items.length === 0}
              trigger={<ChevronDown size={14} aria-hidden="true" />}
            >
              {(close) => (
                <>
                  {SELECT_FILTERS.map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      className="menu-item"
                      role="menuitem"
                      onClick={() => {
                        close();
                        selectBy(f.key);
                      }}
                    >
                      {f.label}
                    </button>
                  ))}
                </>
              )}
            </MenuButton>
          </span>
          {showBulk ? (
            <>
              <button type="button" className="icon-btn" title="Arşivle" aria-label="Seçilenleri arşivle" onClick={() => void runBulk('archive')}>
                <Archive size={17} aria-hidden="true" />
              </button>
              <button type="button" className="icon-btn" title="Sil" aria-label="Seçilenleri çöp kutusuna taşı" onClick={() => void runBulk('trash')}>
                <Trash2 size={17} aria-hidden="true" />
              </button>
              <span className="tb-sep" aria-hidden="true" />
              <button type="button" className="icon-btn" title="Okundu olarak işaretle" aria-label="Okundu olarak işaretle" onClick={() => void runBulk('read')}>
                <MailOpen size={17} aria-hidden="true" />
              </button>
              <button type="button" className="icon-btn" title="Okunmadı olarak işaretle" aria-label="Okunmadı olarak işaretle" onClick={() => void runBulk('unread')}>
                <Mail size={17} aria-hidden="true" />
              </button>
              <button type="button" className="icon-btn" title="Yıldızla" aria-label="Yıldızla" onClick={() => void runBulk('star')}>
                <Star size={17} aria-hidden="true" />
              </button>
              <button type="button" className="icon-btn" title="Yıldızı kaldır" aria-label="Yıldızı kaldır" onClick={() => void runBulk('unstar')}>
                <StarOff size={17} aria-hidden="true" />
              </button>
              <MenuButton title="Klasöre taşı" trigger={<FolderIcon size={17} aria-hidden="true" />}>
                {(close) => (
                  <>
                    <div className="menu-head">Klasöre taşı</div>
                    {moveTargets.length === 0 ? (
                      <div className="hint" style={{ padding: '4px 10px 8px' }}>
                        Taşınacak başka klasör yok.
                      </div>
                    ) : (
                      moveTargets.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className="menu-item"
                          role="menuitem"
                          onClick={() => {
                            close();
                            void runBulk('move', f.id);
                          }}
                        >
                          <FolderIcon size={15} aria-hidden="true" />
                          {f.name}
                        </button>
                      ))
                    )}
                  </>
                )}
              </MenuButton>
              <span className="bulk-info" role="status">
                {selected.size} posta seçildi
                {allSelected && hasNextPage ? ' (yüklenenlerin tümü)' : ''}
              </span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>
                Seçimi kaldır
              </button>
            </>
          ) : (
            <>
              <button type="button" className="icon-btn" title="Listeyi yenile" aria-label="Listeyi yenile" onClick={onRefresh}>
                <RefreshCw size={16} aria-hidden="true" />
              </button>
              <h2 className="toolbar-title">
                <span>{folderName}</span>
              </h2>
              {items.length > 0 ? (
                <span className="tb-count">
                  {items.length}
                  {hasNextPage ? '+' : ''} posta
                </span>
              ) : null}
            </>
          )}
        </div>
      )}

      {mode === 'search' && (filtersOpen || hasAdvanced) ? (
        <div style={{ padding: '10px 10px 0' }}>
          <SearchFilters
            key={`${search.from ?? ''}|${search.subject ?? ''}|${search.body ?? ''}|${search.after ?? ''}|${search.before ?? ''}|${search.searchFolder ?? ''}|${search.hasAttachment ? 1 : 0}|${search.unread ? 1 : 0}`}
            search={search}
            folders={folders ?? []}
            onApply={onApplyFilters}
          />
        </div>
      ) : null}

      {isLoading ? (
        <SkeletonRows count={8} />
      ) : isError ? (
        <div style={{ padding: 12 }}>
          <ErrorBanner message={errorMessage || 'Postalar yüklenemedi.'} onRetry={onRetry} />
        </div>
      ) : items.length === 0 ? (
        mode === 'search' ? (
          <EmptyState icon={<Search size={22} aria-hidden="true" />} title="Sonuç bulunamadı" text="Arama ölçütlerinizi değiştirmeyi veya filtreleri temizlemeyi deneyin.">
            <button type="button" className="btn btn-sm" onClick={onClearSearch}>
              Aramayı kapat
            </button>
          </EmptyState>
        ) : (
          <EmptyState
            icon={<MailOpen size={22} aria-hidden="true" />}
            title={
              folderId === 'drafts'
                ? 'Taslak yok'
                : folderId === 'sent'
                  ? 'Gönderilmiş posta yok'
                  : folderId === 'trash'
                    ? 'Çöp kutusu boş'
                    : folderId === 'archive'
                      ? 'Arşiv boş'
                      : folderId === '__siparis__'
                        ? 'Sipariş konulu posta yok'
                        : folderId === '__iade__'
                          ? 'İade konulu posta yok'
                          : 'Bu klasörde posta yok'
            }
            text="Yeni posta geldiğinde burada görünür."
          >
            <button type="button" className="btn btn-primary btn-sm" onClick={() => go.toCompose({ from: folderId })}>
              Yeni posta yaz
            </button>
          </EmptyState>
        )
      ) : (
        <>
          <VirtualRows
            key={`${rowH}-${mode}-${folderId}-${search.q ?? ''}-${search.from ?? ''}-${search.subject ?? ''}-${search.body ?? ''}-${search.after ?? ''}-${search.before ?? ''}-${search.searchFolder ?? ''}-${search.hasAttachment ? 1 : 0}-${search.unread ? 1 : 0}`}
            items={items}
            rowH={rowH}
            selfEmail={selfEmail}
            activeId={activeId}
            selected={selected}
            onToggleSelect={toggleSelect}
            onOpen={onOpen}
            onToggleStar={toggleStar}
            wide={wide}
            onQuickAction={quickAction}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onLoadMore={onLoadMore}
          />
          {hasNextPage ? (
            <div className="list-foot">
              <button type="button" className="btn btn-ghost btn-sm" onClick={onLoadMore} disabled={isFetchingNextPage}>
                {isFetchingNextPage ? <Spinner size={14} /> : null}
                {isFetchingNextPage ? 'Yükleniyor…' : 'Daha fazla yükle'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
