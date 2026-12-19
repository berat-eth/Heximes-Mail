// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  EMAIL_IFRAME_SANDBOX,
  PRINT_IFRAME_SANDBOX,
  buildEmailSrcdoc,
  sanitizeEmailHtml,
} from '../src/sanitize';

const XSS_VECTORS: [string, string][] = [
  ['script etiketi', '<p>merhaba</p><script>alert(1)</script>'],
  ['büyük harf script', '<SCRIPT SRC="https://kotu.example/x.js"></SCRIPT>'],
  ['img onerror', '<img src="x" onerror="alert(1)">'],
  ['img onerror + data', '<img src="data:image/png;base64,AAAA" onerror=alert(1)>'],
  ['svg onload', '<svg onload="alert(1)"><circle r="10"/></svg>'],
  ['svg script', '<svg><script>alert(1)</script></svg>'],
  ['iframe javascript', '<iframe src="javascript:alert(1)"></iframe>'],
  ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ['object', '<object data="javascript:alert(1)"></object>'],
  ['embed', '<embed src="javascript:alert(1)">'],
  ['javascript link', '<a href="javascript:alert(1)">tıkla</a>'],
  ['javascript link büyük harf', '<a href="JaVaScRiPt:alert(1)">tıkla</a>'],
  ['javascript link boşluklu', '<a href="  javascript:alert(1)">tıkla</a>'],
  ['javascript link satır sonlu', '<a href="java\nscript:alert(1)">tıkla</a>'],
  ['data html link', '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">tıkla</a>'],
  ['vbscript link', '<a href="vbscript:msgbox(1)">tıkla</a>'],
  ['body onload', '<body onload="alert(1)"><p>x</p></body>'],
  ['div onmouseover', '<div onmouseover="alert(1)">üzerine gel</div>'],
  ['form + onsubmit', '<form action="https://kotu.example"><input name="x"><button onclick="alert(1)">gönder</button></form>'],
  ['button formaction', '<button formaction="javascript:alert(1)">gönder</button>'],
  ['style etiketi @import', '<style>@import url("https://kotu.example/x.css");</style><p>x</p>'],
  ['style özniteliği url()', '<div style="background-image:url(javascript:alert(1))">x</div>'],
  ['style expression', '<div style="width:expression(alert(1))">x</div>'],
  ['style behavior', '<div style="behavior:url(#default#time2)">x</div>'],
  ['style kaçış url', '<div style="background:u\\72l(https://kotu.example/x.png)">x</div>'],
  ['meta refresh', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
  ['link etiketi', '<link rel="stylesheet" href="https://kotu.example/x.css">'],
  ['base etiketi', '<base href="https://kotu.example/">'],
  ['srcset', '<img srcset="https://kotu.example/a.png 1x" src="data:image/png;base64,AAAA" onload="alert(1)">'],
  ['on* çoklu', '<p onclick="alert(1)" onmouseenter="alert(2)" onfocus="alert(3)" tabindex="0">x</p>'],
  ['template', '<template><script>alert(1)</script></template>'],
  ['noscript', '<noscript><img src="x" onerror="alert(1)"></noscript>'],
  ['video/source', '<video src="x" onerror="alert(1)"><source src="y" onerror="alert(2)"></video>'],
  ['autofocus', '<input autofocus onfocus="alert(1)">'],
  ['xlink:href', '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>'],
  ['kimlik bilgili link', '<a href="https://kullanici:sifre@example.com/">example.com</a>'],
  ['ping', '<a href="https://example.com/" ping="https://kotu.example/izle">example.com</a>'],
  ['details ontoggle', '<details open ontoggle="alert(1)"><summary>x</summary></details>'],
  ['math href', '<math><a href="javascript:alert(1)">x</a></math>'],
  ['bozuk tırnak', '"><script>alert(1)</script><img src=x onerror=alert(1)>'],
];

function assertSanitized(out: string): void {
  expect(out).not.toMatch(/<script/i);
  expect(out).not.toMatch(/<\/?(iframe|object|embed|svg|math|form|input|button|textarea|select|style|link|meta|base|template|noscript|video|audio|details|dialog)\b/i);
  expect(out).not.toMatch(/\son[a-z]+\s*=/i);
  expect(out).not.toMatch(/javascript:/i);
  expect(out).not.toMatch(/vbscript:/i);
  expect(out).not.toMatch(/srcdoc/i);
  expect(out).not.toMatch(/formaction/i);
  expect(out).not.toMatch(/xlink:href/i);
  expect(out).not.toMatch(/background-image\s*:\s*url/i);
  expect(out).not.toMatch(/expression\s*\(/i);
  expect(out).not.toMatch(/@import/i);
  expect(out).not.toMatch(/behavior\s*:/i);

  const doc = new DOMParser().parseFromString(`<div>${out}</div>`, 'text/html');
  for (const a of Array.from(doc.querySelectorAll('a'))) {
    const href = a.getAttribute('href');
    if (href !== null) {
      expect(href).toMatch(/^(https?:|mailto:)/i);
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    } else {
      expect(a.classList.contains('hp-blocked')).toBe(true);
    }
  }
  for (const el of Array.from(doc.querySelectorAll('[style]'))) {
    const style = (el.getAttribute('style') ?? '').toLowerCase();
    expect(style).not.toMatch(/url\s*\(|expression|@import|javascript:|behavior|-moz-binding|\\/);
  }
}

describe('gelen HTML temizleme (XSS)', () => {
  it.each(XSS_VECTORS)('%s etkisizleştirilir', (_name, vector) => {
    assertSanitized(sanitizeEmailHtml(vector));
  });

  it('en az 25 saldırı örneği sınanır', () => {
    expect(XSS_VECTORS.length).toBeGreaterThanOrEqual(25);
  });

  it('zararsız biçimlendirmeyi korur', () => {
    const out = sanitizeEmailHtml(
      '<h1>Başlık</h1><p>Merhaba <strong>Ayşe</strong>, <em>siparişiniz</em> yolda.</p>' +
        '<table><tbody><tr><td colspan="2">Ürün</td></tr></tbody></table>' +
        '<a href="https://example.com/siparis">example.com</a>',
    );
    expect(out).toContain('<h1>Başlık</h1>');
    expect(out).toContain('<strong>Ayşe</strong>');
    expect(out).toContain('<em>siparişiniz</em>');
    expect(out).toContain('<table>');
    expect(out).toContain('<td');
    expect(out).toContain('href="https://example.com/siparis"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).not.toContain('hp-link-warning');
  });

  it('görünen adresi farklı bağlantıyı uyarıyla işaretler', () => {
    const out = sanitizeEmailHtml('<a href="https://baska-adres.example/teklif">https://magaza-guvenli.example/teklif</a>');
    expect(out).toContain('class="hp-link-warning"');
    expect(out).toContain('bağlantı adresi farklı: baska-adres.example');
    expect(out).toContain('href="https://baska-adres.example/teklif"');
  });

  it('güvenli olmayan bağlantıyı etkisizleştirip uyarı ekler', () => {
    const out = sanitizeEmailHtml('<a href="javascript:alert(1)">tıkla</a>');
    expect(out).not.toContain('href');
    expect(out).toContain('hp-blocked');
    expect(out).toContain('bağlantı güvenli olmadığı için etkisizleştirildi');
  });

  it('style içindeki güvenli bildirimleri korur, tehlikeli olanları atar', () => {
    const out = sanitizeEmailHtml('<p style="color:#0E7C4A; background-image:url(https://kotu.example/x.png); font-weight:bold">x</p>');
    expect(out).toContain('color:#0E7C4A');
    expect(out).toContain('font-weight:bold');
    expect(out).not.toContain('background-image');
    expect(out).not.toContain('kotu.example');
  });

  it('iframe kum havuzu betiklere ve same-origin iznine asla birlikte izin vermez', () => {
    expect(EMAIL_IFRAME_SANDBOX).not.toContain('allow-scripts');
    expect(EMAIL_IFRAME_SANDBOX).not.toContain('allow-same-origin');
    expect(PRINT_IFRAME_SANDBOX).not.toContain('allow-scripts');
    expect(PRINT_IFRAME_SANDBOX).not.toContain('allow-forms');
  });
});

describe('buildEmailSrcdoc', () => {
  const paper = {
    background: '#ffffff',
    ink: '#16201c',
    muted: '#5b6b64',
    link: '#0e7c4a',
    warnBackground: '#fff4d6',
    warnInk: '#5c4300',
    warnBorder: '#d9a400',
  };

  it('uzak görseller kapalıyken yalnızca data: görsellere izin veren CSP gömer', () => {
    const doc = buildEmailSrcdoc('<p>merhaba</p>', { showImages: false, paper });
    expect(doc).toContain('http-equiv="Content-Security-Policy"');
    expect(doc).toContain("default-src &#39;none&#39;");
    expect(doc).toContain('img-src data:; style-src &#39;unsafe-inline&#39;');
    expect(doc).toContain('frame-src &#39;none&#39;');
    expect(doc).toContain('<p>merhaba</p>');
    expect(doc).toContain('#ffffff');
  });

  it('görseller açıkken blob: kaynaklı vekil görsellere izin verir, script kaynağı yine yoktur', () => {
    const doc = buildEmailSrcdoc('<img src="blob:https://x">', { showImages: true, paper });
    expect(doc).toContain('img-src data: blob:;');
    expect(doc).not.toMatch(/script-src\s+'unsafe/);
    expect(doc).not.toContain('allow-scripts');
  });
});
