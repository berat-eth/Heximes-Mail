import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ConnectionState } from '@heximes/shared';
import { invalidateMail } from './queries';
import { useToast } from './toast';

interface SentEvent {
  type: 'sent';
  sendId: string;
  ok: boolean;
  error?: string;
}

/** Sunucu olay akışına (SSE) bağlanır; bağlantı durumunu ve önbellek tazelemelerini yönetir. */
export function useEvents(): ConnectionState {
  const qc = useQueryClient();
  const toast = useToast();
  const [state, setState] = useState<ConnectionState>('reconnecting');

  useEffect(() => {
    let es: EventSource;
    try {
      es = new EventSource('/api/events', { withCredentials: true });
    } catch {
      setState('offline');
      return;
    }

    let wasConnected = false;
    let everConnected = false;
    es.addEventListener('connection', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data as string) as { state: ConnectionState };
        setState(data.state);
        // Kopup yeniden bağlanınca aradaki değişiklikleri kaçırmamak için listeyi tazele.
        if (data.state === 'connected' && !wasConnected && everConnected) invalidateMail(qc);
        wasConnected = data.state === 'connected';
        if (wasConnected) everConnected = true;
      } catch {
        // Bozuk olay yoksayılır.
      }
    });

    es.addEventListener('new-mail', () => {
      invalidateMail(qc);
      toast.push({ message: 'Yeni posta geldi.' });
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        document.hidden
      ) {
        try {
          new Notification('Heximes Mail', { body: 'Yeni bir postanız var.' });
        } catch {
          // Bildirim gösterilemezse sessizce devam edilir.
        }
      }
    });

    es.addEventListener('flags', () => {
      invalidateMail(qc);
    });

    es.addEventListener('sent', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data as string) as SentEvent;
        if (data.ok) toast.push({ message: 'Postanız gönderildi.' });
        else toast.push({ message: data.error ?? 'Posta gönderilemedi.', tone: 'error' });
      } catch {
        // Bozuk olay yoksayılır.
      }
      invalidateMail(qc);
    });

    es.onerror = () => {
      wasConnected = false;
      setState('reconnecting');
    };

    return () => {
      es.close();
    };
  }, [qc, toast]);

  return state;
}
