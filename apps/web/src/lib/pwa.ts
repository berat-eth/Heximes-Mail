import { useEffect, useState } from 'react';

/** Chromium tabanlı tarayıcıların "yükle" olayı (standart DOM tiplerinde yok). */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

/** Hizmet çalışanını kaydeder ve yükleme olayını yakalar. Geliştirme modunda çalışmaz. */
export function setupPwa(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Kayıt başarısızsa uygulama normal web sayfası olarak çalışmaya devam eder.
    });
  });
}

export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** Tarayıcı yüklemeye izin veriyorsa `install` işlevini döndürür; aksi halde null. */
export function useInstallPrompt(): (() => Promise<void>) | null {
  const [available, setAvailable] = useState(() => deferred !== null);
  useEffect(() => {
    const fn = () => setAvailable(deferred !== null);
    listeners.add(fn);
    fn();
    return () => {
      listeners.delete(fn);
    };
  }, []);
  if (!available || isStandalone()) return null;
  return async () => {
    const ev = deferred;
    if (!ev) return;
    await ev.prompt();
    await ev.userChoice;
    deferred = null;
    notify();
  };
}
