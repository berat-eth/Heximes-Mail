import { describe, expect, it } from 'vitest';
import { LABEL_FOLDERS, labelForSubject, labelOfFolder } from '../src';

describe('labelForSubject', () => {
  it.each([
    ['İade talebi', 'iade'],
    ['İADE TALEBİ', 'iade'],
    ['iademi yaptım', 'iade'],
    ['İadesi onaylandı', 'iade'],
    ['Geri gönderim kodu', 'iade'],
    ['Ürün değişim formu', 'iade'],
    ['Değişim talebi', 'iade'],
    ['Your refund is on the way', 'iade'],
    ['Return request #12', 'iade'],
    ['Return label attached', 'iade'],
    ['Siparişiniz alındı', 'siparis'],
    ['SİPARİŞİM NEREDE', 'siparis'],
    ['Re: Siparişim', 'siparis'],
    ['Kargom ne zaman gelir', 'siparis'],
    ['Kargo takip numarası', 'siparis'],
    ['Kargo güncellemesi', 'siparis'],
    ['Kargoya verildi', 'siparis'],
    ['Teslimat bilgisi', 'siparis'],
    ['Teslim edildi', 'siparis'],
    ['Your order has shipped', 'siparis'],
    ['Order #4412', 'siparis'],
    ['Order confirmation', 'siparis'],
    ['Order number 7', 'siparis'],
    ['Sipariş iadesi', 'iade'],
  ])('%s → %s', (subject, label) => {
    expect(labelForSubject(subject)).toBe(label);
  });

  it.each(['Kargo bedava', 'ziyade', 'In order to proceed', 'border', 'Fiyat değişimi', 'Return to office', ''])(
    '%s etiketsiz',
    (subject) => {
      expect(labelForSubject(subject)).toBeNull();
    },
  );

  it('sanal klasörleri etikete çevirir', () => {
    expect(LABEL_FOLDERS.map((f) => f.id)).toEqual(['__siparis__', '__iade__']);
    expect(labelOfFolder('__iade__')).toBe('iade');
    expect(labelOfFolder('inbox')).toBeNull();
  });
});
