import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { QueryClient, QueryClientProvider, useQueries, useQuery } from '@tanstack/react-query';
import { normalizeEmail, type SessionAccount, type SessionInfo } from '@heximes/shared';
import { createApi, fetchSession, sessionApi, setCsrfToken, type Api } from './api';
import { lockKey } from './pgp';
import { QUERY_DEFAULTS, rootClient, sessionQuery } from './root-client';
import { useToast } from './toast';

// ---- hesap başına istemci ve API ----
// Her hesabın kendi QueryClient'ı vardır: önbellekler birbirine karışamaz.
const clients = new Map<string, QueryClient>();
const apis = new Map<string, Api>();

export function getClient(accountId: string): QueryClient {
  let c = clients.get(accountId);
  if (!c) {
    c = new QueryClient({ defaultOptions: QUERY_DEFAULTS });
    clients.set(accountId, c);
  }
  return c;
}

/** Aynı hesap için hep aynı örnek döner; geciken işlemler başladıkları andaki örneği tutar. */
export function getApi(accountId: string): Api {
  let a = apis.get(accountId);
  if (!a) {
    a = createApi(accountId);
    apis.set(accountId, a);
  }
  return a;
}

export function dropAccount(accountId: string): void {
  clients.get(accountId)?.clear();
  clients.delete(accountId);
  apis.delete(accountId);
  rootClient.removeQueries({ queryKey: ['hesap-ozet', accountId] });
}

function dropAll(): void {
  for (const id of [...clients.keys()]) dropAccount(id);
  rootClient.clear();
  rootClient.setQueryData(sessionQuery.queryKey, null);
  lockKey();
}

// ---- etkin hesap: sekme başına sessionStorage, son kullanılan localStorage (yalnız kimlik) ----
const TAB_KEY = 'hp.hesap';
const LAST_KEY = 'hp.sonHesap';

function readStore(store: 'session' | 'local', key: string): string | null {
  try {
    return (store === 'session' ? window.sessionStorage : window.localStorage).getItem(key);
  } catch {
    return null;
  }
}

function rememberActive(id: string): void {
  try {
    window.sessionStorage.setItem(TAB_KEY, id);
    window.localStorage.setItem(LAST_KEY, id);
  } catch {
    // Depolama kapalıysa etkin hesap yalnız bellekte tutulur.
  }
}

/** Kayıtlı kimlik oturumda yoksa ilk hesap kullanılır. */
export function pickActive(accounts: SessionAccount[]): SessionAccount | null {
  const wanted = readStore('session', TAB_KEY) ?? readStore('local', LAST_KEY);
  return accounts.find((a) => a.id === wanted) ?? accounts[0] ?? null;
}

// ---- bağlamlar ----
interface AccountsValue {
  accounts: SessionAccount[];
  active: SessionAccount;
  setActive: (id: string) => void;
}

const AccountsContext = createContext<AccountsValue | null>(null);
const ApiContext = createContext<Api | null>(null);

export function useSession() {
  return useQuery(sessionQuery, rootClient);
}

export function useAccountsOptional(): AccountsValue | null {
  return useContext(AccountsContext);
}

export function useAccounts(): AccountsValue {
  const v = useContext(AccountsContext);
  if (!v) throw new Error('Hesap bağlamı yok.');
  return v;
}

export function useApi(): Api {
  const a = useContext(ApiContext);
  if (!a) throw new Error('Hesap API bağlamı yok.');
  return a;
}

/** Bağlamdaki hesabın kimliği. */
export function useAccountId(): string {
  return useApi().accountId;
}

/** Oturumdaki hesapları ve etkin hesabı sağlar; oturumdan düşen hesabın önbelleğini siler. */
export function AccountsProvider({ children }: { children: ReactNode }) {
  const { data: session } = useSession();
  const toast = useToast();
  const accounts = useMemo(() => session?.accounts ?? [], [session]);
  const [activeId, setActiveId] = useState<string | null>(() => pickActive(accounts)?.id ?? null);
  const active = accounts.find((a) => a.id === activeId) ?? accounts[0] ?? null;

  useEffect(() => {
    if (active) rememberActive(active.id);
  }, [active]);

  useEffect(() => {
    for (const id of [...clients.keys()]) if (!accounts.some((a) => a.id === id)) dropAccount(id);
  }, [accounts]);

  // Sunucu bir hesabın oturumda olmadığını bildirdi: oturum bilgisi yenilenir, yalnız o hesap düşer.
  useEffect(() => {
    const onLost = (ev: Event) => {
      const id = (ev as CustomEvent<{ accountId?: string | null }>).detail?.accountId;
      const lost = accounts.find((a) => a.id === id);
      void fetchSession().then((info) => {
        if (info) rootClient.setQueryData(sessionQuery.queryKey, info);
      });
      if (lost) toast.push({ message: `${lost.email} hesabının oturumu sona erdi. Lütfen hesabı yeniden ekleyin.`, tone: 'error' });
    };
    window.addEventListener('hp-account-lost', onLost);
    return () => window.removeEventListener('hp-account-lost', onLost);
  }, [accounts, toast]);

  const setActive = useCallback((id: string) => {
    // Yönlendirme korumaları kayıttan okuduğu için önce kaydedilir.
    rememberActive(id);
    setActiveId(id);
  }, []);
  const value = useMemo(() => (active ? { accounts, active, setActive } : null), [accounts, active, setActive]);
  if (!value) return null;
  return <AccountsContext.Provider value={value}>{children}</AccountsContext.Provider>;
}

/**
 * Hesabın QueryClient'ını ve API'sini alt ağaca verir. Hesap değişince çağıran taraf `key={id}` ile
 * alt ağacı yeniden kurar; böylece eski hesabın verisi yeni hesapta görünmez.
 */
export function AccountScope({ id, children }: { id: string; children: ReactNode }) {
  return (
    <QueryClientProvider client={getClient(id)}>
      <ApiContext.Provider value={getApi(id)}>{children}</ApiContext.Provider>
    </QueryClientProvider>
  );
}

// ---- hesap özetleri (menü: ad, renk, okunmamış sayı) ----
export interface AccountSummary {
  unread: number;
  displayName: string;
  color: number;
}

export function useAccountSummaries(accounts: SessionAccount[]): Map<string, AccountSummary | undefined> {
  const results = useQueries(
    {
      queries: accounts.map((a) => ({
        queryKey: ['hesap-ozet', a.id],
        enabled: !a.mustChangePassword,
        staleTime: 30_000,
        refetchInterval: 60_000,
        retry: false,
        queryFn: async (): Promise<AccountSummary> => {
          const api = getApi(a.id);
          const [folders, settings] = await Promise.all([api.folders(), api.settings()]);
          const inbox = folders.items.find((f) => f.kind === 'inbox');
          return { unread: inbox?.unread ?? 0, displayName: settings.displayName, color: settings.accountColor };
        },
      })),
    },
    rootClient,
  );
  return useMemo(() => new Map(accounts.map((a, i) => [a.id, results[i]?.data])), [accounts, results]);
}

// ---- oturum işlemleri ----
function applySession(info: SessionInfo): void {
  setCsrfToken(info.csrfToken);
  rootClient.setQueryData(sessionQuery.queryKey, info);
}

/** Hesap ekler; eklenen hesap etkin olur (yeni oturum anahtarı ve CSRF belirteci uygulanır). */
export async function addAccountToSession(
  email: string,
  password: string,
  server: Parameters<typeof sessionApi.addAccount>[2],
): Promise<SessionAccount> {
  const info = await sessionApi.addAccount(email, password, server);
  rootClient.setQueryData(sessionQuery.queryKey, info);
  const added = info.accounts.find((a) => a.email === normalizeEmail(email));
  const account = added ?? info.accounts[info.accounts.length - 1]!;
  rememberActive(account.id);
  // Ekli hesabın eski verisi (aynı hesap yeniden eklendiyse) kalmasın.
  dropAccount(account.id);
  return account;
}

/** Sunucuda bir hesap oturumdan çıktıktan sonra yerel durumu eşitler; oturum bittiyse true döner. */
export async function syncAfterRemoval(id: string, ended: boolean): Promise<boolean> {
  if (ended) {
    dropAll();
    return true;
  }
  dropAccount(id);
  const info = await fetchSession();
  if (info) {
    applySession(info);
    return false;
  }
  dropAll();
  return true;
}

/** Bir hesaptan çıkar; son hesapsa oturum biter ve true döner. */
export async function removeAccountFromSession(id: string): Promise<boolean> {
  const { ended } = await sessionApi.removeAccount(id);
  return syncAfterRemoval(id, ended);
}

export async function logoutAllAccounts(): Promise<void> {
  try {
    await sessionApi.logout();
  } finally {
    dropAll();
  }
}

/** Oturum tamamen bitti (401): her şey yerel olarak temizlenir. */
export function endLocalSession(): void {
  dropAll();
}
