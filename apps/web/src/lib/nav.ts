import { useMemo } from 'react';
import { useAccountsOptional } from './accounts';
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
  const activeId = useAccountsOptional()?.active.id;
  return useMemo<Go>(
    () => ({
      toMail: (search) => {
        void raw({ to: '/posta', search });
      },
      toMailReplace: (search) => {
        void raw({ to: '/posta', search, replace: true });
      },
      // Uygulama kabuğundayken yazma ekranı sağdaki panelde açılır; dışında tam sayfa /yaz kullanılır.
      // Yazılan postanın hesabı açıldığı andaki etkin hesaptır; sonradan hesap değişse de sabit kalır.
      toCompose: (search) => {
        const withAccount = { ...search, hesap: search?.hesap ?? activeId };
        if (openDrawer) openDrawer(withAccount);
        else void raw({ to: '/yaz', search: withAccount });
      },
      toComposeReplace: (search) => {
        const withAccount = { ...search, hesap: search?.hesap ?? activeId };
        if (openDrawer) openDrawer(withAccount);
        else void raw({ to: '/yaz', search: withAccount, replace: true });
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
    [raw, openDrawer, activeId],
  );
}

export function useMailSearch(): MailSearch {
  return useRouterState({ select: (s) => ({ ...(s.location.search as MailSearch) }) });
}

export function usePathname(): string {
  return useRouterState({ select: (s) => s.location.pathname });
}
