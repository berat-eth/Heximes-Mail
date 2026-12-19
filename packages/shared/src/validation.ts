// Giden posta doğrulaması: başlık enjeksiyonu (CRLF) pazarlıksız reddedilir.

export const LIMITS = {
  maxAttachments: 10,
  maxTotalAttachmentBytes: 25 * 1024 * 1024,
  maxSubjectLength: 500,
  maxRecipients: 50,
  maxHtmlLength: 5 * 1024 * 1024,
  /** Şifreli ileti (ekler dahil, zırhlı) üst sınırı. */
  maxEncryptedLength: 48 * 1024 * 1024,
  minPasswordLength: 10,
} as const;

export function hasHeaderBreak(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

export function isValidEmail(value: string): boolean {
  const v = value.trim();
  if (v.length < 4 || v.length > 254) return false;
  if (hasHeaderBreak(v) || /[\s<>()",;:\\[\]]/.test(v)) return false;
  const at = v.indexOf('@');
  if (at <= 0 || at !== v.lastIndexOf('@')) return false;
  const local = v.slice(0, at);
  const domain = v.slice(at + 1);
  if (local.length > 64 || domain.length > 253) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(l))) return false;
  return labels[labels.length - 1]!.length >= 2;
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export interface AddressInput {
  name?: string;
  email: string;
}

export function validateAddress(address: AddressInput, label = 'Alıcı'): string | null {
  if (hasHeaderBreak(address.email) || hasHeaderBreak(address.name ?? '')) {
    return `${label} adresi satır sonu içeremez.`;
  }
  if (!isValidEmail(address.email)) return `${label} adresi geçerli değil.`;
  if ((address.name ?? '').length > 200) return `${label} adı çok uzun.`;
  return null;
}

export interface OutboundCheckInput {
  subject: string;
  to: AddressInput[];
  cc: AddressInput[];
  bcc: AddressInput[];
  attachmentIds: string[];
  html?: string;
  inReplyTo?: string;
  references?: string[];
}

export function validateOutbound(input: OutboundCheckInput, fromEmail: string): string[] {
  const errors: string[] = [];
  if (!isValidEmail(fromEmail)) errors.push('Gönderen adresi geçerli değil.');
  if (hasHeaderBreak(input.subject)) errors.push('Konu satır sonu içeremez.');
  if (input.subject.length > LIMITS.maxSubjectLength) errors.push('Konu çok uzun.');
  if ((input.html ?? '').length > LIMITS.maxHtmlLength) errors.push('Posta içeriği çok büyük.');

  const all = [...input.to, ...input.cc, ...input.bcc];
  if (input.to.length === 0) errors.push('En az bir alıcı gerekli.');
  if (all.length > LIMITS.maxRecipients) errors.push('Çok fazla alıcı var.');
  const seen = new Set<string>();
  for (const a of all) {
    const err = validateAddress(a);
    if (err && !errors.includes(err)) errors.push(err);
    const key = a.email.trim().toLowerCase();
    if (seen.has(key)) errors.push('Aynı alıcı birden fazla kez yazılmış.');
    seen.add(key);
  }
  if (input.attachmentIds.length > LIMITS.maxAttachments) {
    errors.push(`En fazla ${LIMITS.maxAttachments} ek eklenebilir.`);
  }
  for (const id of [input.inReplyTo, ...(input.references ?? [])]) {
    if (id && (hasHeaderBreak(id) || id.length > 900)) errors.push('Yanıt başlığı geçersiz.');
  }
  return [...new Set(errors)];
}

export function sanitizeFilename(name: string, fallback = 'ek'): string {
  let out = name
    .replace(/[\r\n\0]/g, '')
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .replace(/[\\/]/g, '_')
    .replace(/^[.\s]+/, '')
    .trim();
  if (out.length > 180) {
    const dot = out.lastIndexOf('.');
    const ext = dot > 0 ? out.slice(dot).slice(0, 20) : '';
    out = out.slice(0, 180 - ext.length) + ext;
  }
  return out || fallback;
}

export function validateNewPassword(current: string, next: string, confirm?: string): string | null {
  if (hasHeaderBreak(next)) return 'Şifre satır sonu içeremez.';
  if (next.length < LIMITS.minPasswordLength) {
    return `Yeni şifre en az ${LIMITS.minPasswordLength} karakter olmalı.`;
  }
  if (next.length > 200) return 'Yeni şifre çok uzun.';
  if (next === current) return 'Yeni şifre mevcut şifreyle aynı olamaz.';
  if (confirm !== undefined && next !== confirm) return 'Şifreler eşleşmiyor.';
  return null;
}

/** RFC 5322 katlama satırlarını açar; başlık değerini tek satıra indirir. */
export function unfoldHeader(value: string): string {
  return value.replace(/\r?\n[\t ]+/g, ' ').trim();
}
