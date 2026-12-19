import { useEffect, useMemo, useState } from 'react';
import type { ConnectionState, SessionAccount } from '@heximes/shared';
import { getClient, type AccountSummary } from './accounts';
import { invalidateMail } from './queries';
import { rootClient } from './root-client';
import { useToast } from './toast';

interface EventData {
  hesap: string;
  state?: ConnectionState;
  ok?: boolean;
  error?: string;
}

/** Hesabı anlatan kısa ad: varsa görünen ad, yoksa adres. */
function accountLabel(account: SessionAccount): string {
  const summary = rootClient.getQueryData<AccountSummary>(['hesap-ozet', account.id]);
  return summary?.displayName || account.email;
}

/**
 * Sekme başına tek olay akışı (SSE): oturumdaki tüm hesapların olayları `hesap` kimliğiyle gelir.
 * Hesap eklenip çıkarılınca akış yeniden kurulur. Dönen değer etkin hesabın bağlantı durumudur.
 */
export function useEvents(accounts: SessionAccount[], activeId: string): ConnectionState {
  const toast = useToast();
  const [states, setStates] = useState<Record<string, ConnectionState>>({});
  // Yalnız hesap kümesi değişince yeniden bağlanılır.
  const idKey = useMemo(() => accounts.map((a) => a.id).sort().join(','), [accounts]);

  useEffect(() => {
    const byId = new Map(accounts.map((a) => [a.id, a]));
    let es: EventSource;
    try {
      es = new EventSource('/api/events', { withCredentials: true });
    } catch {
      setStates({});
      return;
    }
    const seen = new Map<string, { was: boolean; ever: boolean }>();
    const parse = (ev: Event): EventData | null => {
      try {
        const data = JSON.parse((ev as MessageEvent).data as string) as EventData;
        return typeof data.hesap === 'string' && byId.has(data.hesap) ? data : null;
      } catch {
        return null;
      }
    };
    const invalidateSummary = (id: string) => {
      void rootClient.invalidateQueries({ queryKey: ['hesap-ozet', id] });
      // Birleşik gelen kutusu kendi durumunu tuttuğundan ayrıca haber verilir.
      window.dispatchEvent(new CustomEvent('hp-mail-changed', { detail: { accountId: id } }));
    };

    es.addEventListener('connection', (ev) => {
      const data = parse(ev);
      if (!data?.state) return;
      const st = seen.get(data.hesap) ?? { was: false, ever: false };
      setStates((prev) => ({ ...prev, [data.hesap]: data.state! }));
      // Kopup yeniden bağlanınca aradaki değişiklikleri kaçırmamak için o hesabın listesini tazele.
      if (data.state === 'connected' && !st.was && st.ever) {
        invalidateMail(getClient(data.hesap));
        invalidateSummary(data.hesap);
      }
      st.was = data.state === 'connected';
      if (st.was) st.ever = true;
      seen.set(data.hesap, st);
    });

    es.addEventListener('new-mail', (ev) => {
      const data = parse(ev);
      if (!data) return;
      const account = byId.get(data.hesap)!;
      invalidateMail(getClient(data.hesap));
      invalidateSummary(data.hesap);
      const label = accountLabel(account);
      const multi = byId.size > 1;
      toast.push({ message: multi ? `${label}: yeni posta geldi.` : 'Yeni posta geldi.' });
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
        try {
          new Notification('Heximes Mail', { body: multi ? `${label} hesabına yeni posta geldi.` : 'Yeni bir postanız var.' });
        } catch {
          // Bildirim gösterilemezse sessizce devam edilir.
        }
      }
    });

    es.addEventListener('flags', (ev) => {
      const data = parse(ev);
      if (!data) return;
      invalidateMail(getClient(data.hesap));
      invalidateSummary(data.hesap);
    });

    es.addEventListener('sent', (ev) => {
      const data = parse(ev);
      if (!data) return;
      if (data.ok) toast.push({ message: 'Postanız gönderildi.' });
      else toast.push({ message: data.error ?? 'Posta gönderilemedi.', tone: 'error' });
      invalidateMail(getClient(data.hesap));
    });

    es.onerror = () => {
      for (const st of seen.values()) st.was = false;
      setStates((prev) => Object.fromEntries(Object.keys(prev).map((k) => [k, 'reconnecting' as const])));
    };

    return () => {
      es.close();
    };
    // `accounts` yalnız kimlik kümesi değişince yeniden okunur.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idKey, toast]);

  return states[activeId] ?? 'reconnecting';
}
