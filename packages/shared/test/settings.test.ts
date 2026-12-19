import { describe, expect, it } from 'vitest';
import { cleanDisplayName, createDefaultSettings, normalizeSettings } from '../src/settings';

describe('kullanıcı ayarları', () => {
  it('varsayılanlarda örnek ad, imza veya hızlı yanıt yoktur', () => {
    expect(createDefaultSettings()).toMatchObject({ displayName: '', signatureHtml: '', quickReplies: [] });
  });

  it('gönderen adı başlık enjeksiyonuna karşı temizlenir', () => {
    expect(cleanDisplayName('Berat\r\nBcc: kurban@ornek.com')).toBe('Berat Bcc: kurban@ornek.com');
    expect(cleanDisplayName('  Heximes   Destek  ')).toBe('Heximes Destek');
    expect(cleanDisplayName('x'.repeat(300))).toHaveLength(100);
    expect(cleanDisplayName(42)).toBe('');
  });

  it('kayıtta gönderen adı korunur', () => {
    expect(normalizeSettings({ displayName: 'Berat Şimşek' }).displayName).toBe('Berat Şimşek');
  });
});
