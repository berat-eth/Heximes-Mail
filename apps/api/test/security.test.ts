import { describe, expect, it } from 'vitest';
import { fetchRemoteImage, isBlockedAddress } from '../src/media/proxy';
import { sniffPreview, sniffRasterImage } from '../src/lib/preview';

describe('SSRF koruması', () => {
  it('özel, loopback, link-local, metadata ve ayrılmış adresleri engeller', () => {
    const blocked = [
      '127.0.0.1',
      '127.10.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
      '192.0.2.10',
      '::',
      '::1',
      'fe80::1',
      'fd00::1',
      'fc00::abcd',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '2001:db8::1',
    ];
    for (const ip of blocked) expect(isBlockedAddress(ip), ip).toBe(true);
  });

  it('genel amaçlı adreslere izin verir', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });

  it('güvenli olmayan şema, kimlik bilgisi, bağlantı noktası ve yerel adları reddeder', async () => {
    const bad = [
      'file:///C:/Windows/win.ini',
      'ftp://example.com/a.png',
      'gopher://example.com/',
      'http://user:pass@example.com/a.png',
      'http://example.com:8080/a.png',
      'http://localhost/a.png',
      'http://127.0.0.1/a.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/a.png',
      'http://10.0.0.1/a.png',
      'http://[::ffff:127.0.0.1]/a.png',
      'http://ic-sunucu.local/a.png',
      'data:image/png;base64,AAAA',
    ];
    for (const url of bad) {
      await expect(fetchRemoteImage(url), url).rejects.toThrow();
    }
  });
});

describe('içerik türü tanıma', () => {
  it('raster görselleri baytlardan tanır, SVG/HTML’i tanımaz', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const gif = Buffer.from('GIF89a......', 'latin1');
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);
    const pdf = Buffer.from('%PDF-1.7 ...');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const html = Buffer.from('<html><body><script>alert(1)</script></body></html>');
    expect(sniffPreview(png)).toBe('png');
    expect(sniffPreview(jpg)).toBe('jpeg');
    expect(sniffPreview(gif)).toBe('gif');
    expect(sniffPreview(webp)).toBe('webp');
    expect(sniffPreview(pdf)).toBe('pdf');
    expect(sniffPreview(svg)).toBeNull();
    expect(sniffPreview(html)).toBeNull();
    expect(sniffRasterImage(svg)).toBeNull();
    expect(sniffRasterImage(pdf)).toBeNull();
    expect(sniffPreview(Buffer.from('MZ'))).toBeNull();
  });
});
