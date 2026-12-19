import type { Address } from '@heximes/shared';

const tr = 'tr-TR';

export function formatListDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  const day = 86_400_000;
  if (t >= startOfToday) return new Intl.DateTimeFormat(tr, { hour: '2-digit', minute: '2-digit' }).format(d);
  if (t >= startOfToday - day) return 'Dün';
  if (d.getFullYear() === now.getFullYear()) {
    return new Intl.DateTimeFormat(tr, { day: 'numeric', month: 'short' }).format(d);
  }
  return new Intl.DateTimeFormat(tr, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}

export function formatFullDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(tr, { dateStyle: 'long', timeStyle: 'short' }).format(d);
}

export function formatShortDate(value: string | number | Date): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(tr, { dateStyle: 'medium' }).format(d);
}

export function formatDateTime(value: string | number | Date): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(tr, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${new Intl.NumberFormat(tr, { maximumFractionDigits: 1 }).format(bytes / 1024)} KB`;
  return `${new Intl.NumberFormat(tr, { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} MB`;
}

export function formatMoney(value: number): string {
  return new Intl.NumberFormat(tr, { style: 'currency', currency: 'TRY', maximumFractionDigits: 2 }).format(value);
}

export function initials(nameOrEmail: string): string {
  const clean = nameOrEmail.trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (Array.from(parts[0]!)[0] ?? '').toLocaleUpperCase(tr) + (Array.from(parts[1]!)[0] ?? '').toLocaleUpperCase(tr);
  }
  return Array.from(parts[0]!).slice(0, 2).join('').toLocaleUpperCase(tr);
}

export function senderName(a: Address): string {
  return a.name.trim() || a.email;
}

export function shortAddress(a: Address): string {
  return a.name.trim() ? `${a.name} <${a.email}>` : a.email;
}

export function timeAgo(ts: number, now = Date.now()): string {
  const diff = Math.max(0, Math.round((now - ts) / 60000));
  if (diff < 1) return 'az önce';
  if (diff < 60) return `${diff} dakika önce`;
  const hours = Math.round(diff / 60);
  if (hours < 24) return `${hours} saat önce`;
  const days = Math.round(hours / 24);
  return `${days} gün önce`;
}

export function htmlToPlain(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  doc.querySelectorAll('p, div, li, tr, h1, h2, h3, blockquote').forEach((el) => el.insertAdjacentText('afterend', '\n'));
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}
