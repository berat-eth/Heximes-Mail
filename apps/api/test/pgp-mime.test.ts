import { describe, expect, it } from 'vitest';
import PostalMime from 'postal-mime';
import { buildEncryptedRaw } from '../src/mail/imap/provider';
import { wkdUrls } from '../src/lib/pgp-keys';

describe('PGP/MIME zarfı', () => {
  it('RFC 3156 yapısını kurar ve Bcc başlığını yazmaz', async () => {
    const armored = '-----BEGIN PGP MESSAGE-----\n\nabc\n-----END PGP MESSAGE-----\n';
    const raw = await buildEncryptedRaw(
      {
        from: { name: 'Berat', address: 'berat@heximes.com.tr' },
        to: [{ name: '', address: 'ayse@ornek.com' }],
        bcc: [{ name: '', address: 'gizli@ornek.com' }],
        subject: 'Konu',
        messageId: '<x@heximes.local>',
      },
      armored,
    );
    const text = raw.toString();
    expect(text).toMatch(/Content-Type: multipart\/encrypted; protocol="application\/pgp-encrypted";/);
    expect(text).toContain('Version: 1');
    expect(text).toContain(armored.trim());
    expect(text).not.toMatch(/gizli@ornek\.com/);
    const parsed = await PostalMime.parse(raw);
    expect(parsed.attachments.map((a) => a.mimeType)).toEqual(['application/pgp-encrypted', 'application/octet-stream']);
  });

  it('WKD adresini taslak standarttaki örnekle aynı üretir', () => {
    expect(wkdUrls('Joe.Doe@Example.ORG')[1]).toBe(
      'https://example.org/.well-known/openpgpkey/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=joe.doe',
    );
  });
});

describe('konuşma araması için güvenli kelime', () => {
  it('Türkçe büyük/küçük harf tuzaklarından kaçınır', async () => {
    const { safeSearchToken } = await import('../src/mail/imap/provider');
    const { normalizeSubject } = await import('@heximes/shared');
    // "INFO" tr-TR ile "ınfo" olur; sunucuda eşleşmez → seçilmemeli
    expect(safeSearchToken(normalizeSubject('INFO: Sipariş Onayı #48213'))).toBe('48213');
    expect(safeSearchToken(normalizeSubject('Toplantı  notları'))).toBe('toplant');
    expect(safeSearchToken(normalizeSubject('Şiir'))).toBeNull();
  });
});
