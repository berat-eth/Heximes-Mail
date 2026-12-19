import { describe, expect, it } from 'vitest';
import {
  fillPlaceholders,
  hasHeaderBreak,
  isValidEmail,
  linkTextMismatch,
  linkify,
  safeHref,
  sanitizeFilename,
  unknownPlaceholders,
  validateAddress,
  validateNewPassword,
  validateOutbound,
} from '../src';

describe('giden posta doğrulaması', () => {
  const base = { subject: 'Merhaba', to: [{ name: 'Ali', email: 'ali@example.com' }], cc: [], bcc: [], attachmentIds: [] };

  it('CRLF / satır sonu içeren başlıkları reddeder', () => {
    expect(hasHeaderBreak('a\r\nb')).toBe(true);
    expect(hasHeaderBreak('a\nb')).toBe(true);
    expect(hasHeaderBreak('a\0b')).toBe(true);
    expect(hasHeaderBreak('temiz konu')).toBe(false);
    expect(validateOutbound({ ...base, subject: 'Konu\r\nBcc: kotu@example.com' }, 'info@yesilvadi.com')).toContain(
      'Konu satır sonu içeremez.',
    );
    expect(validateOutbound({ ...base, to: [{ name: 'Ali', email: 'ali@example.com\r\nBcc: x@y.com' }] }, 'info@yesilvadi.com').join(' ')).toMatch(/satır sonu|geçerli değil/);
    expect(validateAddress({ name: 'Ali\r\nBcc: x@y.com', email: 'ali@example.com' })).toMatch(/satır sonu/);
  });

  it('geçerli adresleri kabul eder, geçersizleri reddeder', () => {
    expect(isValidEmail('ayse.kaya@example.com')).toBe(true);
    expect(isValidEmail('destek+tr@yesil-vadi.com.tr')).toBe(true);
    for (const bad of ['a@b', 'a@b.c', '@example.com', 'a@@example.com', 'a b@example.com', 'a@example..com', 'a@-example.com', 'a@example.com.']) {
      expect(isValidEmail(bad), bad).toBe(false);
    }
    expect(validateOutbound(base, 'info@yesilvadi.com')).toEqual([]);
  });

  it('alıcı yoksa, çok fazla alıcı varsa veya aynı alıcı tekrarlanırsa uyarır', () => {
    expect(validateOutbound({ ...base, to: [] }, 'info@yesilvadi.com')).toContain('En az bir alıcı gerekli.');
    expect(validateOutbound({ ...base, cc: [{ name: 'Ali', email: 'ALI@example.com' }] }, 'info@yesilvadi.com')).toContain(
      'Aynı alıcı birden fazla kez yazılmış.',
    );
    const many = Array.from({ length: 60 }, (_, i) => ({ name: 'K', email: `k${i}@example.com` }));
    expect(validateOutbound({ ...base, to: many }, 'info@yesilvadi.com')).toContain('Çok fazla alıcı var.');
    expect(validateOutbound({ ...base, subject: 'x'.repeat(501) }, 'info@yesilvadi.com')).toContain('Konu çok uzun.');
    expect(
      validateOutbound({ ...base, attachmentIds: Array.from({ length: 11 }, (_, i) => `a${i}`) }, 'info@yesilvadi.com'),
    ).toContain('En fazla 10 ek eklenebilir.');
  });

  it('dosya adını temizler, Türkçe karakterleri korur', () => {
    expect(sanitizeFilename('Ödeme-Şeması_Çğıöşü.pdf')).toBe('Ödeme-Şeması_Çğıöşü.pdf');
    expect(sanitizeFilename('..\\..\\etc\\passwd')).toBe('_.._etc_passwd');
    expect(sanitizeFilename('ek\r\nBcc: x@y.com.txt')).toBe('ekBcc: x@y.com.txt');
    expect(sanitizeFilename('\u0000\u0007', 'ek')).toBe('ek');
    expect(sanitizeFilename('  ...  ')).toBe('ek');
    expect(sanitizeFilename(`${'a'.repeat(300)}.pdf`).length).toBeLessThanOrEqual(180);
  });

  it('yeni şifre kuralları', () => {
    expect(validateNewPassword('demo1234', 'kisa', 'kisa')).toMatch(/en az 10/);
    expect(validateNewPassword('demo123456', 'demo123456', 'demo123456')).toMatch(/aynı olamaz/);
    expect(validateNewPassword('demo1234', 'yeni-sifre-2026', 'farkli-sifre')).toMatch(/eşleşmiyor/);
    expect(validateNewPassword('demo1234', 'yeni-sifre-2026', 'yeni-sifre-2026')).toBeNull();
  });
});

describe('hızlı yanıt yer tutucuları', () => {
  it('bilinen anahtarları doldurur, bilinmeyenleri olduğu gibi bırakır', () => {
    const text = 'Merhaba {{musteri_adi}}, {{siparis_no}} kargoda ({{takip_no}}). {{bilinmeyen}}';
    const out = fillPlaceholders(text, { musteri_adi: 'Ayşe Kaya', siparis_no: 'SV-10482', takip_no: 'HK-8842-1903' });
    expect(out).toBe('Merhaba Ayşe Kaya, SV-10482 kargoda (HK-8842-1903). {{bilinmeyen}}');
    expect(unknownPlaceholders(text)).toEqual(['bilinmeyen']);
  });

  it('eksik değerler için boş metin koyar', () => {
    expect(fillPlaceholders('{{musteri_adi}} / {{takip_no}}', { musteri_adi: 'Mehmet' })).toBe('Mehmet / [Takip no]');
  });
});

describe('bağlantı güvenliği', () => {
  it('yalnızca http/https/mailto kabul eder', () => {
    expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHref('http://example.com')).toBe('http://example.com/');
    expect(safeHref('mailto:destek@example.com')).toBe('mailto:destek@example.com');
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///C:/Windows/win.ini',
      'https://user:pass@example.com/',
      'https://example.com/\nSet-Cookie: x=1',
      '//example.com',
      'ftp://example.com/a',
      'mailto:olmayan-adres',
    ]) {
      expect(safeHref(bad), bad).toBeNull();
    }
  });

  it('bağlantı metni farklı adres gösteriyorsa yakalar', () => {
    expect(linkTextMismatch('https://banka.example/giris', 'https://baska-adres.example/teklif')).toBe(true);
    expect(linkTextMismatch('banka.example', 'https://banka.example/giris')).toBe(false);
    expect(linkTextMismatch('www.example.com', 'https://example.com/yol')).toBe(false);
    expect(linkTextMismatch('Devamını oku', 'https://baska.example/x')).toBe(false);
    expect(linkTextMismatch('destek@example.com', 'mailto:baska@example.com')).toBe(true);
    expect(linkTextMismatch('destek@example.com', 'mailto:destek@example.com')).toBe(false);
  });

  it('linkify düz metni güvenli parçalara ayırır', () => {
    const tokens = linkify('Detay: https://example.com/siparis. Sorular için destek@example.com adresine yazın.');
    const links = tokens.filter((t) => t.type === 'link');
    expect(links.map((l) => l.href)).toEqual(['https://example.com/siparis', 'mailto:destek@example.com']);
    expect(links.map((l) => l.text)).toEqual(['https://example.com/siparis', 'destek@example.com']);
    expect(tokens[0]).toEqual({ type: 'text', text: 'Detay: ' });
  });
});
