import { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';
import { AccountScope, AccountsProvider, endLocalSession, pickActive, useAccountsOptional } from './lib/accounts';
import { fetchSession } from './lib/api';
import { AppShell } from './components/AppShell';
import { ChangePasswordPage, LoginPage } from './components/AuthPages';
import { ComposePage } from './components/ComposePage';
import { MailPage } from './components/MailPage';
import { SettingsPage } from './components/SettingsPage';
import { sessionQuery, type ComposeSearch, type MailSearch } from './lib/queries';
import { useToast } from './lib/toast';

interface RouterContext {
  queryClient: QueryClient;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function bool(v: unknown): true | undefined {
  return v === true || v === '1' || v === 'true' ? true : undefined;
}

function parseMailSearch(raw: Record<string, unknown>): MailSearch {
  return {
    folder: str(raw.folder),
    mesaj: str(raw.mesaj),
    m: str(raw.m),
    q: str(raw.q),
    from: str(raw.from),
    subject: str(raw.subject),
    body: str(raw.body),
    after: str(raw.after),
    before: str(raw.before),
    hasAttachment: bool(raw.hasAttachment),
    unread: bool(raw.unread),
    searchFolder: str(raw.searchFolder),
  };
}

function parseComposeSearch(raw: Record<string, unknown>): ComposeSearch {
  const mode = raw.mode;
  return {
    mode: mode === 'reply' || mode === 'replyAll' || mode === 'forward' ? mode : undefined,
    replyTo: str(raw.replyTo),
    draftId: str(raw.draftId),
    from: str(raw.from),
    hesap: str(raw.hesap),
  };
}

function NotFound() {
  return (
    <div className="auth-page auth-page-simple">
      <main className="auth-card" style={{ textAlign: 'center' }}>
        <h1 className="auth-title">Sayfa bulunamadı</h1>
        <p className="auth-sub">Aradığınız sayfa taşınmış veya hiç var olmamış olabilir.</p>
        <a className="btn btn-primary" href="/posta" style={{ justifyContent: 'center' }}>
          Postaya dön
        </a>
      </main>
    </div>
  );
}

/** Oturum kontrolü gibi açılış istekleri başarısız olursa (çevrimdışı, sunucu kapalı) gösterilir. */
function RootError({ reset }: { reset: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [online, setOnline] = useState(() => navigator.onLine);
  const [busy, setBusy] = useState(false);

  const retry = async () => {
    setBusy(true);
    try {
      await qc.invalidateQueries({ queryKey: ['session'] });
      reset();
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const on = () => {
      setOnline(true);
      void retry();
    };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
    // retry her çizimde yeniden oluşur; dinleyici yalnız bir kez bağlanır.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="auth-page auth-page-simple">
      <main className="auth-card" style={{ textAlign: 'center', maxWidth: 420 }}>
        <img src="/logo.png" alt="" width={48} height={48} style={{ margin: '0 auto 16px', display: 'block' }} />
        <span className="empty-icon" aria-hidden="true" style={{ margin: '0 auto 14px' }}>
          <WifiOff size={22} />
        </span>
        <h1 className="auth-title" style={{ fontSize: 22 }}>
          {online ? 'Sunucuya ulaşılamıyor' : 'İnternet bağlantısı yok'}
        </h1>
        <p className="auth-sub">
          {online
            ? 'Heximes Mail sunucusu şu an yanıt vermiyor. Birazdan tekrar deneyin.'
            : 'Bağlantı geri geldiğinde Heximes Mail kendiliğinden yeniden açılacak.'}
        </p>
        <button
          type="button"
          className="btn btn-primary auth-submit"
          onClick={() => void retry()}
          disabled={busy}
        >
          <RefreshCw size={15} aria-hidden="true" className={busy ? 'spinner' : undefined} />
          Tekrar dene
        </button>
      </main>
    </div>
  );
}

function RootComponent() {
  const qc = useQueryClient();
  const router = useRouter();
  const toast = useToast();

  useEffect(() => {
    let checking = false;
    // 401 tüm oturumun bittiği anlamına gelir; ama oturum anahtarı yenilenirken (hesap ekleme) uçuştaki
    // bir istek de 401 alabilir. Önce oturum gerçekten bitti mi diye bakılır.
    const onUnauthorized = () => {
      if (checking) return;
      checking = true;
      void fetchSession()
        .catch(() => undefined)
        .then((info) => {
          if (info === undefined) return;
          if (info) {
            qc.setQueryData(['session'], info);
            return;
          }
          endLocalSession();
          qc.clear();
          qc.setQueryData(['session'], null);
          if (router.state.location.pathname !== '/giris') {
            toast.push({
              message: 'Oturumunuz sona erdi. Lütfen yeniden giriş yapın.',
              tone: 'error',
            });
          }
          const raw = router.navigate as unknown as (opts: Record<string, unknown>) => unknown;
          void raw({ to: '/giris', replace: true });
        })
        .finally(() => {
          checking = false;
        });
    };
    window.addEventListener('hp-unauthorized', onUnauthorized);
    return () => window.removeEventListener('hp-unauthorized', onUnauthorized);
  }, [qc, router, toast]);

  return <Outlet />;
}

/** Tam sayfa yazma ekranı: posta, adres çubuğundaki (yoksa etkin) hesabın bağlamında yazılır. */
function ComposeRoute() {
  return (
    <AccountsProvider>
      <ComposeRouteInner />
    </AccountsProvider>
  );
}

function ComposeRouteInner() {
  const accounts = useAccountsOptional()!;
  const hesap = useRouterState({ select: (s) => (s.location.search as ComposeSearch).hesap });
  const id = accounts.accounts.find((a) => a.id === hesap)?.id ?? accounts.active.id;
  return (
    <AccountScope key={id} id={id}>
      <ComposePage />
    </AccountScope>
  );
}

export function createAppRouter(queryClient: QueryClient) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: RootComponent,
    notFoundComponent: NotFound,
    errorComponent: RootError,
  });

  const girisRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/giris',
    component: LoginPage,
    beforeLoad: async ({ context }) => {
      const session = await context.queryClient.ensureQueryData(sessionQuery);
      if (session) {
        throw redirect({ to: pickActive(session.accounts)?.mustChangePassword ? '/sifre-degistir' : '/posta' } as never);
      }
    },
  });

  const sifreRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/sifre-degistir',
    component: ChangePasswordPage,
    beforeLoad: async ({ context }) => {
      const session = await context.queryClient.ensureQueryData(sessionQuery);
      if (!session) throw redirect({ to: '/giris' } as never);
      if (!pickActive(session.accounts)?.mustChangePassword) throw redirect({ to: '/posta' } as never);
    },
  });

  const appLayoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: '_app',
    component: AppShell,
    beforeLoad: async ({ context }) => {
      const session = await context.queryClient.ensureQueryData(sessionQuery);
      if (!session) throw redirect({ to: '/giris' } as never);
      if (pickActive(session.accounts)?.mustChangePassword) throw redirect({ to: '/sifre-degistir' } as never);
      return { session };
    },
  });

  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    beforeLoad: () => {
      throw redirect({ to: '/posta' } as never);
    },
  });

  const postaRoute = createRoute({
    getParentRoute: () => appLayoutRoute,
    path: '/posta',
    validateSearch: (search: Record<string, unknown>): MailSearch => parseMailSearch(search),
    component: MailPage,
  });

  const ayarlarRoute = createRoute({
    getParentRoute: () => appLayoutRoute,
    path: '/ayarlar',
    component: SettingsPage,
  });

  const composeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/yaz',
    validateSearch: (search: Record<string, unknown>): ComposeSearch => parseComposeSearch(search),
    component: ComposeRoute,
    beforeLoad: async ({ context }) => {
      const session = await context.queryClient.ensureQueryData(sessionQuery);
      if (!session) throw redirect({ to: '/giris' } as never);
      if (pickActive(session.accounts)?.mustChangePassword) throw redirect({ to: '/sifre-degistir' } as never);
    },
  });

  const routeTree = rootRoute.addChildren([
    indexRoute,
    girisRoute,
    sifreRoute,
    appLayoutRoute.addChildren([postaRoute, ayarlarRoute]),
    composeRoute,
  ]);

  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: false,
    scrollRestoration: false,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;
