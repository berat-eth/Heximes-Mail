import { useEffect, useState } from 'react';
import { Outlet } from '@tanstack/react-router';
import { Folder, PenLine, Search, Settings, WifiOff } from 'lucide-react';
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
    <ComposeDrawerProvider>
      <AppShellInner />
    </ComposeDrawerProvider>
  );
}

function AppShellInner() {
  const { bp } = usePrefs();
  const drawer = useComposeDrawer();
  const composeState = drawer?.state ?? null;
  const conn = useEvents();
  const [railOpen, setRailOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    setRailOpen(false);
  }, [pathname]);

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
        {composeState ? (
          <aside className="compose-drawer" aria-label="Posta yaz">
            <ComposePage
              key={composeState.key}
              drawerSearch={composeState.search}
              onClose={() => drawer?.close()}
            />
          </aside>
        ) : null}
      </div>
      <BottomNav onOpenRail={() => setRailOpen(true)} />
    </div>
  );
}
