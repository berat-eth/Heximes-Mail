import { useMemo } from 'react';
import { useComposeDrawer } from './compose';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import type { ComposeSearch, MailSearch } from './queries';

type RawNavigate = (opts: Record<string, unknown>) => unknown;

export interface Go {
  toMail: (search: MailSearch | ((prev: MailSearch) => MailSearch)) => void;
  toMailReplace: (search: MailSearch) => void;
  toCompose: (search?: ComposeSearch) => void;
  toComposeReplace: (search?: ComposeSearch) => void;
  toSettings: () => void;
  toLogin: () => void;
  toPassword: () => void;
}

/** Yönlendirmeleri tek yerde toplar; arama parametreleri doğrulanmış nesnelerle taşınır. */
export function useGo(): Go {
  const navigate = useNavigate();
  const raw = navigate as unknown as RawNavigate;
  const drawer = useComposeDrawer();
  const openDrawer = drawer?.open;
  return useMemo<Go>(
    () => ({
      toMail: (search) => {
        void raw({ to: '/posta', search });
      },
      toMailReplace: (search) => {
        void raw({ to: '/posta', search, replace: true });
      },
      // Uygulama kabuğundayken yazma ekranı sağdaki panelde açılır; dışında tam sayfa /yaz kullanılır.
      toCompose: (search) => {
        if (openDrawer) openDrawer(search);
        else void raw({ to: '/yaz', search: search ?? {} });
      },
      toComposeReplace: (search) => {
        if (openDrawer) openDrawer(search);
        else void raw({ to: '/yaz', search: search ?? {}, replace: true });
      },
      toSettings: () => {
        void raw({ to: '/ayarlar' });
      },
      toLogin: () => {
        void raw({ to: '/giris', replace: true });
      },
      toPassword: () => {
        void raw({ to: '/sifre-degistir', replace: true });
      },
    }),
    [raw, openDrawer],
  );
}

export function useMailSearch(): MailSearch {
  return useRouterState({ select: (s) => ({ ...(s.location.search as MailSearch) }) });
}

export function usePathname(): string {
  return useRouterState({ select: (s) => s.location.pathname });
}
