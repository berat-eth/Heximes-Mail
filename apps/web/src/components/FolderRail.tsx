import { useMemo, useState, type ReactNode } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Inbox,
  Layers,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  Star,
  Trash2,
  PenLine,
} from 'lucide-react';
import { STARRED_FOLDER_ID, type Folder as FolderType } from '@heximes/shared';
import { useAccountSummaries, useAccounts } from '../lib/accounts';
import { useGo, useMailSearch, usePathname } from '../lib/nav';
import { usePrefs } from '../lib/prefs';
import { UNIFIED_FOLDER, hasSearchFilters, useFolders } from '../lib/queries';
import { ErrorBanner, SkeletonRows } from './ui';

function folderIcon(f: FolderType): ReactNode {
  if (f.id === STARRED_FOLDER_ID || f.kind === 'starred') return <Star size={16} aria-hidden="true" />;
  switch (f.kind) {
    case 'inbox':
      return <Inbox size={16} aria-hidden="true" />;
    case 'drafts':
      return <FileText size={16} aria-hidden="true" />;
    case 'sent':
      return <Send size={16} aria-hidden="true" />;
    case 'archive':
      return <Archive size={16} aria-hidden="true" />;
    case 'spam':
      return <ShieldAlert size={16} aria-hidden="true" />;
    case 'label':
      return f.id === '__iade__' ? <RotateCcw size={16} aria-hidden="true" /> : <Package size={16} aria-hidden="true" />;
    case 'trash':
      return <Trash2 size={16} aria-hidden="true" />;
    default: {
      const name = f.name.toLocaleLowerCase('tr-TR');
      if (name.includes('sipariş')) return <Package size={16} aria-hidden="true" />;
      if (name.includes('iade')) return <RotateCcw size={16} aria-hidden="true" />;
      return <Folder size={16} aria-hidden="true" />;
    }
  }
}

export function FolderRail({
  mobileOpen,
  onCloseMobile,
}: {
  mobileOpen: boolean;
  onCloseMobile: () => void;
}) {
  const { prefs, update, bp } = usePrefs();
  const { data: folders, isPending, isError, refetch } = useFolders();
  const pathname = usePathname();
  const mail = useMailSearch();
  const go = useGo();
  const { accounts } = useAccounts();
  const summaries = useAccountSummaries(accounts);
  const totalUnread = accounts.reduce((n, a) => n + (summaries.get(a.id)?.unread ?? 0), 0);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);

  const iconsOnly = bp === 'tablet' ? true : bp === 'desktop' ? prefs.railCollapsed : false;
  const activeFolder =
    pathname === '/posta' && !hasSearchFilters(mail) ? mail.folder || 'inbox' : null;

  const groups = useMemo(() => {
    const map = new Map<string, FolderType[]>();
    for (const f of folders ?? []) {
      const key = f.group || 'Klasörler';
      const list = map.get(key);
      if (list) list.push(f);
      else map.set(key, [f]);
    }
    return Array.from(map.entries());
  }, [folders]);

  const showTip = (el: HTMLElement, text: string) => {
    if (!iconsOnly) return;
    const r = el.getBoundingClientRect();
    setTip({ text, top: r.top + r.height / 2, left: r.right + 8 });
  };

  const goFolder = (id: string) => {
    go.toMail({ folder: id });
    onCloseMobile();
  };

  const railClass = ['rail'];
  if (iconsOnly) railClass.push('collapsed');
  if (bp === 'mobile' && mobileOpen) railClass.push('open');

  return (
    <>
      <nav className={railClass.join(' ')} aria-label="Posta klasörleri">
        <div className="rail-compose-wrap">
          <button
            type="button"
            className="rail-compose"
            onClick={() => {
              go.toCompose({ from: mail.folder || 'inbox' });
              onCloseMobile();
            }}
            title="Yeni posta yaz"
            aria-label="Yeni posta oluştur"
          >
            <PenLine size={20} aria-hidden="true" />
            <span className="rail-compose-label">Oluştur</span>
          </button>
        </div>
        <div className="rail-scroll">
          {accounts.length > 1 ? (
            <div className="rail-group">
              <button
                type="button"
                className={`rail-item${activeFolder === UNIFIED_FOLDER ? ' active' : ''}`}
                aria-current={activeFolder === UNIFIED_FOLDER ? 'page' : undefined}
                title={iconsOnly ? 'Tüm gelen kutuları' : undefined}
                onClick={() => goFolder(UNIFIED_FOLDER)}
                onMouseEnter={(e) => showTip(e.currentTarget, 'Tüm gelen kutuları')}
                onMouseLeave={() => setTip(null)}
                onFocus={(e) => showTip(e.currentTarget, 'Tüm gelen kutuları')}
                onBlur={() => setTip(null)}
              >
                <span className="rail-icon">
                  <Layers size={16} aria-hidden="true" />
                </span>
                <span className="rail-label">Tüm gelen kutuları</span>
                {totalUnread > 0 ? (
                  <span className="rail-badge" aria-label={`${totalUnread} okunmamış`}>
                    {totalUnread > 99 ? '99+' : totalUnread}
                  </span>
                ) : null}
              </button>
            </div>
          ) : null}
          {isPending ? (
            <SkeletonRows count={6} />
          ) : isError ? (
            <div style={{ padding: 6 }}>
              <ErrorBanner message="Klasörler yüklenemedi." onRetry={() => void refetch()} />
            </div>
          ) : (
            groups.map(([groupName, list]) => {
              const collapsed = Boolean(collapsedGroups[groupName]) && !iconsOnly && bp !== 'mobile';
              return (
                <div className="rail-group" key={groupName}>
                  <button
                    type="button"
                    className="rail-group-head"
                    aria-expanded={!collapsed}
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }))
                    }
                    tabIndex={iconsOnly ? -1 : 0}
                  >
                    <span>{groupName}</span>
                    {collapsed ? (
                      <ChevronRight size={13} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={13} aria-hidden="true" />
                    )}
                  </button>
                  {!collapsed
                    ? list.map((f) => {
                        const active = activeFolder === f.id;
                        const unread = f.unread;
                        const drafts = f.kind === 'drafts';
                        const badgeCount = drafts ? f.total : unread;
                        const badgeLabel = drafts
                          ? `${f.total} taslak`
                          : unread > 0
                            ? `${unread} okunmamış`
                            : '';
                        return (
                          <button
                            key={f.id}
                            type="button"
                            className={`rail-item${active ? ' active' : ''}`}
                            aria-current={active ? 'page' : undefined}
                            title={iconsOnly ? f.name : undefined}
                            onClick={() => goFolder(f.id)}
                            onMouseEnter={(e) => showTip(e.currentTarget, f.name)}
                            onMouseLeave={() => setTip(null)}
                            onFocus={(e) => showTip(e.currentTarget, f.name)}
                            onBlur={() => setTip(null)}
                          >
                            <span className="rail-icon">{folderIcon(f)}</span>
                            <span className="rail-label">{f.name}</span>
                            {badgeCount > 0 ? (
                              <span
                                className={`rail-badge${drafts ? ' muted' : ''}`}
                                aria-label={badgeLabel}
                              >
                                {badgeCount > 99 ? '99+' : badgeCount}
                              </span>
                            ) : null}
                          </button>
                        );
                      })
                    : null}
                </div>
              );
            })
          )}
        </div>
        <div className="rail-foot">
          <button
            type="button"
            className={`rail-item${pathname === '/ayarlar' ? ' active' : ''}`}
            aria-current={pathname === '/ayarlar' ? 'page' : undefined}
            title={iconsOnly ? 'Ayarlar' : undefined}
            onClick={() => {
              go.toSettings();
              onCloseMobile();
            }}
            onMouseEnter={(e) => showTip(e.currentTarget, 'Ayarlar')}
            onMouseLeave={() => setTip(null)}
            onFocus={(e) => showTip(e.currentTarget, 'Ayarlar')}
            onBlur={() => setTip(null)}
          >
            <span className="rail-icon">
              <Settings size={16} aria-hidden="true" />
            </span>
            <span className="rail-label">Ayarlar</span>
          </button>
          {bp === 'desktop' ? (
            <button
              type="button"
              className="rail-item"
              onClick={() => update({ railCollapsed: !prefs.railCollapsed })}
              title={iconsOnly ? 'Kenar çubuğunu genişlet' : undefined}
              aria-label={iconsOnly ? 'Kenar çubuğunu genişlet' : 'Kenar çubuğunu daralt'}
              onMouseEnter={(e) =>
                showTip(e.currentTarget, iconsOnly ? 'Kenar çubuğunu genişlet' : 'Kenar çubuğunu daralt')
              }
              onMouseLeave={() => setTip(null)}
              onFocus={(e) =>
                showTip(e.currentTarget, iconsOnly ? 'Kenar çubuğunu genişlet' : 'Kenar çubuğunu daralt')
              }
              onBlur={() => setTip(null)}
            >
              <span className="rail-icon">
                {iconsOnly ? (
                  <PanelLeftOpen size={16} aria-hidden="true" />
                ) : (
                  <PanelLeftClose size={16} aria-hidden="true" />
                )}
              </span>
              <span className="rail-label">
                {iconsOnly ? 'Genişlet' : 'Daralt'}
              </span>
            </button>
          ) : null}
        </div>
      </nav>
      {tip && iconsOnly ? (
        <span
          className="rail-tip"
          style={{
            position: 'fixed',
            top: tip.top,
            left: tip.left,
            transform: 'translateY(-50%)',
            opacity: 1,
            visibility: 'visible',
          }}
          role="tooltip"
        >
          {tip.text}
        </span>
      ) : null}
    </>
  );
}
