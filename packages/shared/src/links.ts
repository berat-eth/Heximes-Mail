import { hasHeaderBreak } from './validation';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Yalnızca http, https ve mailto şemalarına izin verir; kimlik bilgili adresleri reddeder. */
export function safeHref(href: string): string | null {
  const value = href.trim();
  if (!value || hasHeaderBreak(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      if (url.username || url.password) return null;
      return url.href;
    }
    if (url.protocol === 'mailto:') {
      const address = decodeURIComponent(url.pathname).trim();
      if (!/^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/u.test(address)) return null;
      return `mailto:${address}`;
    }
  } catch {
    return null;
  }
  return null;
}

export function hostLabel(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
}

/** "<a>metin</a>" içindeki görünen adres, bağlantının gerçek hedefinden farklı mı? */
export function linkTextMismatch(text: string, href: string): boolean {
  const t = text.trim();
  if (!t || /\s/.test(t)) return false;
  let target: URL;
  try {
    target = new URL(href);
  } catch {
    return false;
  }
  if (target.protocol === 'mailto:') {
    const shownEmail = t.toLowerCase();
    return shownEmail.includes('@') && shownEmail !== decodeURIComponent(target.pathname).toLowerCase();
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;

  const looksLikeUrl =
    /^(https?:\/\/|www\.)/i.test(t) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(t);
  if (!looksLikeUrl) return false;
  let shown: URL;
  try {
    shown = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return false;
  }
  return hostLabel(shown.hostname) !== hostLabel(target.hostname);
}

export interface TextToken {
  type: 'text' | 'link';
  text: string;
  href?: string;
}

const LINK_RE =
  /((?:https?:\/\/|www\.)[^\s<>"']+|[\w.!#$%&'*+/=?^`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;

/** Düz metni güvenli bağlantı parçalarına ayırır (React ile basmak için; HTML üretmez). */
export function linkify(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const start = m.index ?? 0;
    const full = m[0];
    let raw = full;
    // Sondaki noktalama işaretlerini bağlantıdan ayır.
    const trailing = /[.,;:!?)\]}'"]+$/.exec(raw);
    if (trailing) raw = raw.slice(0, raw.length - trailing[0].length);
    if (start > last) tokens.push({ type: 'text', text: text.slice(last, start) });
    const isEmail = raw.includes('@') && !/^(https?:\/\/|www\.)/i.test(raw);
    const href = safeHref(
      isEmail ? `mailto:${raw}` : /^www\./i.test(raw) ? `https://${raw}` : raw,
    );
    if (href) tokens.push({ type: 'link', text: raw, href });
    else tokens.push({ type: 'text', text: raw });
    last = start + raw.length;
  }
  if (last < text.length) tokens.push({ type: 'text', text: text.slice(last) });
  return tokens;
}
