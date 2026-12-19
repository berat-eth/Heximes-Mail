import type { CommerceProvider, CustomerProfile } from '@heximes/shared';

/** Sahte müşteri verisi. Gerçek bağlantı (ERP / e-ticaret) sonradan eklenecek. */
export const FAKE_CUSTOMERS: CustomerProfile[] = [
  {
    email: 'ayse.kaya@gmail.com',
    name: 'Ayşe Kaya',
    phone: '0532 000 00 01',
    customerSince: '2023-04-12',
    orders: [
      {
        id: 'SV-10482',
        date: '2026-12-18',
        status: 'kargoda',
        total: 1249.9,
        items: [
          { name: 'Organik Pamuk Nevresim Takımı', quantity: 1, price: 899.9 },
          { name: 'Yastık Kılıfı', quantity: 2, price: 175 },
        ],
        trackingNo: 'HK-8842-1903',
        carrier: 'Hızlı Kargo',
      },
      {
        id: 'SV-10311',
        date: '2026-11-02',
        status: 'teslim edildi',
        total: 459,
        items: [{ name: 'Bambu Kesme Tahtası', quantity: 1, price: 459 }],
        trackingNo: 'HK-8710-2201',
        carrier: 'Hızlı Kargo',
      },
    ],
    shipment: {
      carrier: 'Hızlı Kargo',
      trackingNo: 'HK-8842-1903',
      status: 'Dağıtımda',
      eta: 'Bugün 17:00’ye kadar',
      events: [
        { date: '2026-12-19T07:40:00+03:00', label: 'Dağıtıma çıktı', location: 'Kadıköy, İstanbul' },
        { date: '2026-12-18T21:10:00+03:00', label: 'Aktarma merkezine ulaştı', location: 'Ataşehir, İstanbul' },
        { date: '2026-12-18T14:05:00+03:00', label: 'Kargoya verildi', location: 'Ümraniye, İstanbul' },
      ],
    },
    returns: [],
  },
  {
    email: 'mehmet.demir@outlook.com',
    name: 'Mehmet Demir',
    phone: '0533 000 00 02',
    customerSince: '2022-09-01',
    orders: [
      {
        id: 'SV-10455',
        date: '2026-12-05',
        status: 'teslim edildi',
        total: 799,
        items: [{ name: 'Çelik Termos 1 L', quantity: 1, price: 799 }],
        trackingNo: 'HK-8792-5510',
        carrier: 'Hızlı Kargo',
      },
    ],
    shipment: null,
    returns: [
      {
        id: 'R-2201',
        date: '2026-12-15',
        orderId: 'SV-10455',
        status: 'inceleniyor',
        reason: 'Ürün beklediğim renkte değil',
      },
    ],
  },
  {
    email: 'sahin.ozturk@yandex.com',
    name: 'Şahin Öztürk',
    customerSince: '2024-01-20',
    orders: [
      {
        id: 'SV-10490',
        date: '2026-12-19',
        status: 'hazırlanıyor',
        total: 2150,
        items: [{ name: 'Çelik Tencere Seti', quantity: 1, price: 2150 }],
      },
    ],
    shipment: null,
    returns: [],
  },
  {
    email: 'zeynep.arslan@icloud.com',
    name: 'Zeynep Arslan',
    phone: '0535 000 00 04',
    customerSince: '2024-06-03',
    orders: [
      {
        id: 'SV-10398',
        date: '2026-11-20',
        status: 'teslim edildi',
        total: 320,
        items: [{ name: 'Kitap Ayracı Seti', quantity: 1, price: 320 }],
        trackingNo: 'HK-8733-9081',
        carrier: 'Hızlı Kargo',
      },
    ],
    shipment: null,
    returns: [
      {
        id: 'R-2190',
        date: '2026-11-28',
        orderId: 'SV-10398',
        status: 'onaylandı',
        reason: 'Hediye olarak alınmıştı, iade ediliyor',
      },
    ],
  },
  {
    email: 'elif.celik@hotmail.com',
    name: 'Elif Çelik',
    customerSince: '2025-02-14',
    orders: [
      {
        id: 'SV-10501',
        date: '2026-12-19',
        status: 'kargoda',
        total: 684.5,
        items: [{ name: 'Organik Bebek Battaniyesi', quantity: 1, price: 684.5 }],
        trackingNo: 'HK-8851-4410',
        carrier: 'Hızlı Kargo',
      },
    ],
    shipment: {
      carrier: 'Hızlı Kargo',
      trackingNo: 'HK-8851-4410',
      status: 'Yolda',
      eta: '20 Aralık Cumartesi',
      events: [
        { date: '2026-12-19T10:15:00+03:00', label: 'Kargoya verildi', location: 'Ümraniye, İstanbul' },
        { date: '2026-12-19T09:02:00+03:00', label: 'Paket hazırlandı', location: 'Ümraniye, İstanbul' },
      ],
    },
    returns: [],
  },
  {
    email: 'burak.sahin@gmail.com',
    name: 'Burak Şahin',
    customerSince: '2021-11-08',
    orders: [
      {
        id: 'SV-10412',
        date: '2026-12-01',
        status: 'iptal',
        total: 1299,
        items: [{ name: 'Kablosuz Kulaklık', quantity: 1, price: 1299 }],
      },
    ],
    shipment: null,
    returns: [
      {
        id: 'R-2210',
        date: '2026-12-08',
        orderId: 'SV-10412',
        status: 'reddedildi',
        reason: 'Ambalajı açılmış',
      },
    ],
  },
];

export function createFakeCommerceProvider(): CommerceProvider {
  const byEmail = new Map(FAKE_CUSTOMERS.map((c) => [c.email.toLowerCase(), c]));
  return {
    async getCustomer(email: string) {
      const hit = byEmail.get(email.trim().toLowerCase());
      return hit ? structuredClone(hit) : null;
    },
  };
}
