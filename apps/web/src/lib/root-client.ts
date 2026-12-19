import { QueryClient } from '@tanstack/react-query';
import { fetchSession } from './api';

export const QUERY_DEFAULTS = {
  queries: {
    refetchOnWindowFocus: false,
    retry: 1,
    staleTime: 5_000,
  },
};

/** Oturum ve hesap özetleri gibi hesaba bağlı olmayan sorgular burada tutulur. */
export const rootClient = new QueryClient({ defaultOptions: QUERY_DEFAULTS });

export const sessionQuery = {
  queryKey: ['session'] as const,
  queryFn: fetchSession,
  staleTime: Infinity,
  retry: false,
};
