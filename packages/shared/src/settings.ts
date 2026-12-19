import type { UserSettings } from './types';

/** Yeni kullanıcı için boş ayarlar: ad, imza ve hızlı yanıtları kullanıcı kendisi belirler. */
export function createDefaultSettings(): UserSettings {
  return {
    displayName: '',
    signatureHtml: '',
    quickReplies: [],
    notifications: { desktop: false },
  };
}

/** Başlıkta kullanılacağı için satır sonu ve denetim karakterleri temizlenir. */
export function cleanDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

export function normalizeSettings(raw: unknown): UserSettings {
  const base = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const signatureHtml = typeof r.signatureHtml === 'string' ? r.signatureHtml.slice(0, 20000) : base.signatureHtml;
  const quickReplies = Array.isArray(r.quickReplies)
    ? r.quickReplies
        .filter((q): q is Record<string, unknown> => !!q && typeof q === 'object')
        .map((q) => ({
          id: String(q.id ?? '').slice(0, 64) || crypto.randomUUID(),
          title: String(q.title ?? '').slice(0, 80),
          body: String(q.body ?? '').slice(0, 4000),
        }))
        .filter((q) => q.title.trim() !== '' || q.body.trim() !== '')
        .slice(0, 30)
    : base.quickReplies;
  const notificationsRaw = (r.notifications ?? {}) as Record<string, unknown>;
  return {
    displayName: cleanDisplayName(r.displayName),
    signatureHtml,
    quickReplies,
    notifications: { desktop: notificationsRaw.desktop === true },
  };
}
