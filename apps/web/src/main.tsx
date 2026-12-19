import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/inter/wght-italic.css';
import './styles/app.css';
import './styles/modern.css';
import { PrefsProvider } from './lib/prefs';
import { ToastProvider } from './lib/toast';
import { createAppRouter } from './router';
import { setupPwa } from './lib/pwa';

setupPwa();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 5_000,
    },
  },
});

const router = createAppRouter(queryClient);
const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('#root öğesi bulunamadı');

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <PrefsProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </PrefsProvider>
    </QueryClientProvider>
  </StrictMode>,
);
