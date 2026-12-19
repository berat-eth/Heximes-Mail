import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/inter/wght-italic.css';
import './styles/app.css';
import './styles/modern.css';
import { PrefsProvider } from './lib/prefs';
import { ToastProvider } from './lib/toast';
import { rootClient } from './lib/root-client';
import { createAppRouter } from './router';
import { setupPwa } from './lib/pwa';

setupPwa();

const router = createAppRouter(rootClient);
const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('#root öğesi bulunamadı');

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={rootClient}>
      <PrefsProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </PrefsProvider>
    </QueryClientProvider>
  </StrictMode>,
);
