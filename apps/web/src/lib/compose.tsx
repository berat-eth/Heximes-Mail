import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { ComposeSearch } from './queries';

/** Sağdaki yazma panelinin durumu. `key` her açılışta artar; form temiz başlar. */
export interface ComposeDrawerState {
  search: ComposeSearch;
  key: number;
}

interface ComposeDrawerApi {
  state: ComposeDrawerState | null;
  open: (search?: ComposeSearch) => void;
  close: () => void;
}

const ComposeDrawerContext = createContext<ComposeDrawerApi | null>(null);

export function ComposeDrawerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ComposeDrawerState | null>(null);

  const open = useCallback((search?: ComposeSearch) => {
    setState((prev) => ({ search: search ?? {}, key: (prev?.key ?? 0) + 1 }));
  }, []);
  const close = useCallback(() => setState(null), []);

  const value = useMemo(() => ({ state, open, close }), [state, open, close]);
  return <ComposeDrawerContext.Provider value={value}>{children}</ComposeDrawerContext.Provider>;
}

/** Uygulama kabuğu içindeyse panel API'sini, değilse null döndürür. */
export function useComposeDrawer(): ComposeDrawerApi | null {
  return useContext(ComposeDrawerContext);
}
