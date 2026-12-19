import createDOMPurify from 'dompurify';
import { escapeHtml, hostLabel, linkTextMismatch, safeHref } from './links';

/**
 * Gelen HTML posta için tek temizleme yolu:
 *   1) DOMPurify (beyaz liste) ile temizlenir,
 *   2) style/satır içi adresler, bağlantılar, görseller yeniden denetlenir,
 *   3) yalnızca kum havuzuna alınmış iframe'e (scripts yok, same-origin yok) konur.
 * Temizlenmemiş HTML hiçbir zaman ana sayfaya basılmaz.
 */

export const EMAIL_IFRAME_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';
export const PRINT_IFRAME_SANDBOX = 'allow-same-origin allow-modals';

const ALLOWED_TAGS = [
  'a', 'abbr', 'address', 'b', 'big', 'blockquote', 'br', 'caption', 'center', 'cite', 'code',
  'col', 'colgroup', 'dd', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'h1', 'h2',
  'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 'small', 'span', 'strike',
  'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'tt',
  'u', 'ul',
];

const ALLOWED_ATTR = [
  'align', 'alt', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'class', 'color', 'colspan',
  'dir', 'face', 'height', 'href', 'lang', 'rel', 'rowspan', 'size', 'src', 'style', 'target',
  'title', 'valign', 'width',
];

const FORBID_TAGS = [
  'style', 'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input',
  'button', 'textarea', 'select', 'option', 'link', 'meta', 'base', 'svg', 'math', 'video', 'audio',
  'source', 'track', 'canvas', 'template', 'dialog', 'details', 'marquee', 'noscript', 'portal',
];

const FORBID_ATTR = [
  'srcset', 'imagesrcset', 'background', 'poster', 'ping', 'formaction', 'action', 'xlink:href',
  'http-equiv', 'autofocus', 'contenteditable', 'draggable', 'srcdoc', 'onerror', 'onclick',
];

// Yalnızca http(s), mailto, cid ve güvenli raster data: görsellerine izin verilir.
const URI_RE = /^(?:(?:https?|mailto|cid):|data:image\/(?:png|jpe?g|gif|webp);base64,)/i;

// CSS içinde uzak kaynak, script veya kaçış denemesi bırakmayan kural.
const STYLE_FORBIDDEN_RE = /url\s*\(|expression\s*\(|javascript:|vbscript:|@import|behavior\s*:|-moz-binding|\\/i;

function resolveWindow(win?: Window): Window {
  const w = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!w) throw new Error('HTML temizleme için DOM gerekli');
  return w;
}

function cleanStyle(style: string): string {
  return style
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d && !STYLE_FORBIDDEN_RE.test(d))
    .join('; ');
}

function warningSpan(doc: Document, text: string): HTMLElement {
  const span = doc.createElement('span');
  span.className = 'hp-link-warning';
  span.setAttribute('role', 'note');
  span.textContent = `Uyarı: ${text}`;
  return span;
}

export function sanitizeEmailHtml(raw: string, win?: Window): string {
  const w = resolveWindow(win);
  const purifier = createDOMPurify(w as unknown as Parameters<typeof createDOMPurify>[0]);
  // Güvenli olmayan bağlantılar DOMPurify tarafından sessizce silinmeden önce işaretlenir;
  // böylece kullanıcıya "etkisizleştirildi" uyarısı gösterilebilir.
  purifier.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'href' && node.nodeName === 'A') {
      const safe = safeHref(data.attrValue);
      if (safe) {
        data.attrValue = safe;
      } else {
        data.keepAttr = false;
        (node as Element).classList.add('hp-blocked');
      }
    }
  });
  const fragment = purifier.sanitize(raw, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ALLOWED_URI_REGEXP: URI_RE,
    FORBID_TAGS,
    FORBID_ATTR,
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as DocumentFragment;

  const doc = w.document;
  const container = doc.createElement('div');
  container.appendChild(fragment);

  for (const el of Array.from(container.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase();

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || FORBID_ATTR.includes(name)) el.removeAttribute(attr.name);
    }

    if (el.hasAttribute('style')) {
      const cleaned = cleanStyle(el.getAttribute('style') ?? '');
      if (cleaned) el.setAttribute('style', cleaned);
      else el.removeAttribute('style');
    }

    if (tag === 'a') {
      const href = el.getAttribute('href');
      el.removeAttribute('target');
      el.removeAttribute('rel');
      if (href !== null) {
        const safe = safeHref(href);
        if (!safe) {
          el.removeAttribute('href');
          el.classList.add('hp-blocked');
          el.insertAdjacentElement(
            'afterend',
            warningSpan(doc, 'bağlantı güvenli olmadığı için etkisizleştirildi.'),
          );
        } else {
          el.setAttribute('href', safe);
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer nofollow');
          if (linkTextMismatch(el.textContent ?? '', safe)) {
            const host = safe.startsWith('mailto:')
              ? safe.slice('mailto:'.length)
              : hostLabel(new URL(safe).hostname);
            el.insertAdjacentElement('afterend', warningSpan(doc, `bağlantı adresi farklı: ${host}`));
          }
        }
      } else if (el.classList.contains('hp-blocked')) {
        el.insertAdjacentElement(
          'afterend',
          warningSpan(doc, 'bağlantı güvenli olmadığı için etkisizleştirildi.'),
        );
      }
    }

    if (tag === 'img') {
      const src = (el.getAttribute('src') ?? '').trim();
      if (!src) {
        el.remove();
        continue;
      }
      el.setAttribute('referrerpolicy', 'no-referrer');
    }
  }

  return container.innerHTML;
}

export interface EmailPaper {
  background: string;
  ink: string;
  muted: string;
  link: string;
  warnBackground: string;
  warnInk: string;
  warnBorder: string;
}

export function emailCsp(showImages: boolean): string {
  return [
    "default-src 'none'",
    `img-src data:${showImages ? ' blob:' : ''}`,
    "style-src 'unsafe-inline'",
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/** Temizlenmiş HTML'i iframe srcdoc belgesine sarar; CSP meta etiketi her zaman içeridedir. */
export function buildEmailSrcdoc(
  sanitizedHtml: string,
  opts: { showImages: boolean; paper: EmailPaper },
): string {
  const p = opts.paper;
  const css = [
    ':root{color-scheme:light}',
    `html,body{margin:0;padding:0;background:${p.background};color:${p.ink}}`,
    'body{padding:20px 22px;font:14px/1.55 "Segoe UI Variable","Segoe UI",system-ui,-apple-system,Arial,sans-serif;overflow-wrap:anywhere;word-break:break-word}',
    'img{max-width:100%;height:auto;border:0}',
    'table{max-width:100%;border-collapse:collapse}',
    `a{color:${p.link}}`,
    `blockquote{margin:8px 0;padding-left:12px;border-left:3px solid ${p.warnBorder};color:${p.muted}}`,
    `pre{white-space:pre-wrap}`,
    `.hp-link-warning{display:inline-block;margin:0 4px;padding:0 6px;border-radius:4px;font:600 11px/1.7 "Segoe UI",system-ui,sans-serif;background:${p.warnBackground};color:${p.warnInk};border:1px solid ${p.warnBorder}}`,
    '.hp-blocked{text-decoration:line-through;opacity:.65}',
    '@media print{body{padding:0}}',
  ].join('\n');
  const csp = escapeHtml(emailCsp(opts.showImages));
  return (
    '<!doctype html><html lang="tr"><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    '<meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light">' +
    `<base target="_blank"><style>${css}</style></head><body>${sanitizedHtml}</body></html>`
  );
}
