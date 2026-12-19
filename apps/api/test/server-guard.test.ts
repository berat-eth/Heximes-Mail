import { beforeEach, describe, expect, it, vi } from 'vitest';

// Düz bir işlev kullanılır: vi.fn reddedilen sözleri izlerken işlenmemiş hata olarak raporlayabiliyor.
type LookupResult = { address: string; family: number }[];
let lookupImpl: () => Promise<LookupResult> = async () => [];
const lookup = {
  mockReset: () => {
    lookupImpl = async () => [];
  },
  mockResolvedValue: (v: LookupResult) => {
    lookupImpl = async () => v;
  },
  mockRejected: (err: Error) => {
    lookupImpl = async () => {
      throw err;
    };
  },
};
vi.mock('node:dns/promises', () => ({ default: { lookup: () => lookupImpl() } }));

const { endpointProblem, resolveCustomEndpoint, settingsProblem } = await import('../src/lib/server-guard');

describe('özel posta sunucusu koruması', () => {
  beforeEach(() => lookup.mockReset());

  it('geçerli alan adı ve portu kabul eder', () => {
    expect(endpointProblem({ host: 'imap.gmail.com', port: 993, secure: true }, 'imap')).toBeNull();
    expect(endpointProblem({ host: 'Mail.Ornek.com.tr.', port: 587, secure: false }, 'smtp')).toBeNull();
  });

  it('IP adreslerini, localhost ve tek etiketli adları reddeder', () => {
    for (const host of ['127.0.0.1', '10.0.0.5', '[::1]', '::1', 'localhost', 'redis', 'intranet']) {
      expect(endpointProblem({ host, port: 993, secure: true }, 'imap'), host).not.toBeNull();
    }
  });

  it('posta dışı portları reddeder', () => {
    expect(endpointProblem({ host: 'mail.ornek.com', port: 6379, secure: true }, 'imap')).toMatch(/portu/);
    expect(endpointProblem({ host: 'mail.ornek.com', port: 993, secure: true }, 'smtp')).toMatch(/portu/);
    expect(endpointProblem({ host: 'mail.ornek.com', port: 22, secure: false }, 'smtp')).toMatch(/portu/);
  });

  it('ayar bütününde ilk sorunu döndürür', () => {
    expect(
      settingsProblem({
        imap: { host: 'imap.ornek.com', port: 993, secure: true },
        smtp: { host: '', port: 465, secure: true },
      }),
    ).toMatch(/SMTP/);
  });

  it('iç ağ IP adresine çözülen alan adını reddeder (DNS ile SSRF)', async () => {
    lookup.mockResolvedValue([{ address: '192.168.1.10', family: 4 }]);
    await expect(resolveCustomEndpoint({ host: 'evil.example.com', port: 993, secure: true }, 'imap')).rejects.toMatchObject({
      code: 'BAD_SERVER',
    });
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]);
    await expect(resolveCustomEndpoint({ host: 'mixed.example.com', port: 993, secure: true }, 'imap')).rejects.toMatchObject({
      code: 'BAD_SERVER',
    });
  });

  it('genel IP adresine sabitler, TLS için alan adını korur ve STARTTLS zorunlu kılar', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const t = await resolveCustomEndpoint({ host: 'SMTP.Example.com', port: 587, secure: false }, 'smtp');
    expect(t).toEqual({ host: '93.184.216.34', servername: 'smtp.example.com', port: 587, secure: false, requireTLS: true });
  });

  it('çözülemeyen adı bağlantı hatası olarak bildirir', async () => {
    lookup.mockRejected(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    let caught: unknown = null;
    try {
      await resolveCustomEndpoint({ host: 'yok.example.com', port: 993, secure: true }, 'imap');
    } catch (err) {
      caught = err;
    }
    expect((caught as { code?: string } | null)?.code).toBe('NO_CONNECTION');
  });
});

describe('özel sunucu izin listesi', () => {
  it('liste boşsa her sunucuya, doluysa yalnız listedeki alan adlarına izin verir', async () => {
    const { hostAllowed } = await import('../src/lib/server-guard');
    expect(hostAllowed('imap.ornek.com', [])).toBe(true);
    expect(hostAllowed('imap.gmail.com', ['gmail.com'])).toBe(true);
    expect(hostAllowed('gmail.com', ['gmail.com'])).toBe(true);
    expect(hostAllowed('gmail.com.saldirgan.net', ['gmail.com'])).toBe(false);
    expect(hostAllowed('kotugmail.com', ['gmail.com'])).toBe(false);
  });
});
