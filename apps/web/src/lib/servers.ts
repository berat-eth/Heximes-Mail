import type { MailServerSettings } from '@heximes/shared';

/** Yaygın posta sağlayıcılarının IMAP/SMTP ayarları. */
export interface ServerPreset {
  id: string;
  label: string;
  domains: string[];
  settings: Omit<MailServerSettings, 'username'>;
  /** Kullanıcıya gösterilecek not (ör. uygulama şifresi gerekir). */
  note?: string;
}

export const SERVER_PRESETS: ServerPreset[] = [
  {
    id: 'gmail',
    label: 'Gmail / Google Workspace',
    domains: ['gmail.com', 'googlemail.com'],
    settings: { imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true } },
    note: 'Gmail normal şifreyi kabul etmez: Google hesabınızda 2 adımlı doğrulamayı açıp bir "uygulama şifresi" oluşturun ve onu girin.',
  },
  {
    id: 'outlook',
    label: 'Outlook / Microsoft 365',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    settings: { imap: { host: 'outlook.office365.com', port: 993, secure: true }, smtp: { host: 'smtp.office365.com', port: 587, secure: false } },
    note: 'Microsoft hesaplarında IMAP için uygulama şifresi gerekebilir; kurumsal hesaplarda yöneticinizin IMAP erişimini açmış olması gerekir.',
  },
  {
    id: 'yandex',
    label: 'Yandex',
    domains: ['yandex.com', 'yandex.com.tr', 'yandex.ru'],
    settings: { imap: { host: 'imap.yandex.com', port: 993, secure: true }, smtp: { host: 'smtp.yandex.com', port: 465, secure: true } },
    note: 'Yandex ayarlarında "IMAP ile erişim" açık olmalı; uygulama şifresi önerilir.',
  },
  {
    id: 'icloud',
    label: 'iCloud',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    settings: { imap: { host: 'imap.mail.me.com', port: 993, secure: true }, smtp: { host: 'smtp.mail.me.com', port: 587, secure: false } },
    note: 'Apple Kimliğinizden uygulamaya özel şifre oluşturmanız gerekir.',
  },
  {
    id: 'yahoo',
    label: 'Yahoo',
    domains: ['yahoo.com', 'ymail.com'],
    settings: { imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true }, smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true } },
    note: 'Yahoo hesap güvenliği ayarlarından uygulama şifresi oluşturun.',
  },
  {
    id: 'zoho',
    label: 'Zoho Mail',
    domains: ['zoho.com', 'zohomail.com'],
    settings: { imap: { host: 'imap.zoho.com', port: 993, secure: true }, smtp: { host: 'smtp.zoho.com', port: 465, secure: true } },
  },
];

export const IMAP_PORT_OPTIONS = [993, 143];
export const SMTP_PORT_OPTIONS = [465, 587, 25, 2525];

export function presetForEmail(email: string): ServerPreset | null {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  return SERVER_PRESETS.find((p) => p.domains.includes(domain)) ?? null;
}

/** Kendi alan adınız için tahmini ayar: mail.alanadi.com (yaygın barındırma düzeni). */
export function guessForDomain(email: string): Omit<MailServerSettings, 'username'> | null {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  return {
    imap: { host: `mail.${domain}`, port: 993, secure: true },
    smtp: { host: `mail.${domain}`, port: 465, secure: true },
  };
}

/** Port seçilince güvenlik türünü uygun değere çeker (993/465 → SSL/TLS, 143/587/25 → STARTTLS). */
export function secureForPort(port: number): boolean {
  return port === 993 || port === 465;
}

const STORAGE_KEY = 'hm.server-settings.v1';

/** Son kullanılan sunucu ayarları bu cihazda hatırlanır (şifre asla saklanmaz). */
export function loadSavedServer(): { enabled: boolean; settings: MailServerSettings } | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { enabled?: unknown; settings?: MailServerSettings };
    const s = parsed.settings;
    if (!s?.imap?.host || !s?.smtp?.host) return null;
    return { enabled: parsed.enabled === true, settings: s };
  } catch {
    return null;
  }
}

export function saveServer(enabled: boolean, settings: MailServerSettings | null): void {
  try {
    if (!settings) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled, settings }));
  } catch {
    // depolama kapalıysa hatırlanmaz
  }
}
