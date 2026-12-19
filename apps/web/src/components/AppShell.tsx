import { useEffect, useState } from 'react';
import { Outlet } from '@tanstack/react-router';
import { Folder, PenLine, Search, Settings, WifiOff } from 'lucide-react';
import { AccountScope, AccountsProvider, useAccounts, useAccountSummaries } from '../lib/accounts';
import { useGo, useMailSearch, usePathname } from '../lib/nav';
import { usePrefs } from '../lib/prefs';
import { hasSearchFilters } from '../lib/queries';
import { useEvents } from '../lib/useEvents';
import { ComposeDrawerProvider, useComposeDrawer } from '../lib/compose';
import { ComposePage } from './ComposePage';
import { FolderRail } from './FolderRail';
import { TopBar } from './TopBar';

function BottomNav({ onOpenRail }: { onOpenRail: () => void }) {
  const go = useGo();
  const pathname = usePathname();
  const mail = useMailSearch();
  const onMail = pathname === '/posta';
  const searching = onMail && hasSearchFilters(mail);

  return (
    <nav className="bottom-nav" aria-label="Alt gezinme">
      <button
        type="button"
        className={onMail && !searching ? 'active' : undefined}
        onClick={onOpenRail}
        aria-label="Klasörler"
      >
        <Folder size={19} aria-hidden="true" />
        Klasörler
      </button>
      <button
        type="button"
        className={searching ? 'active' : undefined}
        onClick={() => {
          if (!onMail) go.toMail({ folder: mail.folder || 'inbox' });
          window.setTimeout(() => document.getElementById('hp-search')?.focus(), 30);
        }}
        aria-label="Ara"
      >
        <Search size={19} aria-hidden="true" />
        Ara
      </button>
      <button
        type="button"
        className="write"
        onClick={() => go.toCompose({ from: mail.folder || 'inbox' })}
        aria-label="Yeni posta yaz"
      >
        <PenLine size={19} aria-hidden="true" />
        Yaz
      </button>
      <button
        type="button"
        className={pathname === '/ayarlar' ? 'active' : undefined}
        onClick={() => go.toSettings()}
        aria-label="Ayarlar"
      >
        <Settings size={19} aria-hidden="true" />
        Ayarlar
      </button>
    </nav>
  );
}

export function AppShell() {
  return (
    <AccountsProvider>
      <ComposeDrawerProvider>
        <AppShellInner />
      </ComposeDrawerProvider>
    </AccountsProvider>
  );
}

function AppShellInner() {
  const { bp } = usePrefs();
  const drawer = useComposeDrawer();
  const composeState = drawer?.state ?? null;
  const { accounts, active } = useAccounts();
  const conn = useEvents(accounts, active.id);
  const summaries = useAccountSummaries(accounts);
  const [railOpen, setRailOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    setRailOpen(false);
  }, [pathname]);

  // Sekme başlığı: etkin hesabın okunmamış sayısı; birden çok hesapta hesabın adı da yazılır.
  const unread = summaries.get(active.id)?.unread ?? 0;
  const label = summaries.get(active.id)?.displayName || active.email;
  const multi = accounts.length > 1;
  useEffect(() => {
    document.title = `${unread > 0 ? `(${unread}) ` : ''}${multi ? `${label} · ` : ''}Heximes Mail`;
    return () => {
      document.title = 'Heximes Mail';
    };
  }, [unread, label, multi]);

  // Yazılmakta olan postanın hesabı oturumdan çıkarıldıysa panel kapanır.
  const composeAccount = composeState?.search.hesap ?? active.id;
  const composeGone = Boolean(composeState) && !accounts.some((a) => a.id === composeAccount);
  const closeDrawer = drawer?.close;
  useEffect(() => {
    if (composeGone) closeDrawer?.();
  }, [composeGone, closeDrawer]);

  return (
    <div className="app-shell">
      <TopBar onOpenRail={() => setRailOpen(true)} conn={conn} />
      {conn === 'offline' ? (
        <div className="offline-bar" role="status">
          <WifiOff size={14} aria-hidden="true" />
          İnternet bağlantısı yok. Bağlantı yeniden kurulmaya çalışılıyor.
        </div>
      ) : null}
      <div className="shell-body">
        {/* Hesap değişince liste ve okuma alanı yeniden kurulur; yazma paneli kendi hesabında kalır. */}
        <AccountScope key={active.id} id={active.id}>
          <FolderRail mobileOpen={railOpen} onCloseMobile={() => setRailOpen(false)} />
          {bp === 'mobile' && railOpen ? (
            <button
              type="button"
              className="rail-backdrop"
              aria-label="Klasör menüsünü kapat"
              onClick={() => setRailOpen(false)}
            />
          ) : null}
          <Outlet />
        </AccountScope>
        {composeState && !composeGone ? (
          <aside className="compose-drawer" aria-label="Posta yaz">
            <AccountScope id={composeAccount}>
              <ComposePage
                key={composeState.key}
                drawerSearch={composeState.search}
                onClose={() => drawer?.close()}
              />
            </AccountScope>
          </aside>
        ) : null}
      </div>
      <BottomNav onOpenRail={() => setRailOpen(true)} />
    </div>
  );
}
