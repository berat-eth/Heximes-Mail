import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeConversationId, labelForSubject, threadKeyFor } from '@heximes/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import * as openpgp from 'openpgp';
import { buildApp } from '../src/app';
import { accountIdFor } from '../src/lib/account';
import type { AppConfig } from '../src/config';
import { createFakeCommerceProvider } from './support/fake-commerce';
import { FakeMailProvider } from './support/fake-mail/provider';

const testConfig: AppConfig = {
  nodeEnv: 'test',
  port: 0,
  host: '127.0.0.1',
  serveWeb: false,
  webDist: '',
  sessionTtlMs: 60 * 60 * 1000,
  logLevel: 'silent',
  sendUndoMs: 60,
  imap: { host: 'imap.ornek.com', port: 993, secure: true },
  smtp: { host: 'smtp.ornek.com', port: 465, secure: true },
  redisUrl: '',
  credKey: '',
  trustProxy: false,
  allowCustomServers: true,
};

interface Auth {
  cookie: string;
  csrf: string;
  email: string;
}

function firstSetCookie(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first ?? '').split(';')[0] ?? '';
}

function mutHeaders(auth: Auth): Record<string, string> {
  return {
    cookie: auth.cookie,
    'x-requested-with': 'heximes-posta',
    'x-csrf-token': auth.csrf,
  };
}

async function login(app: FastifyInstance, email: string, password: string): Promise<Auth> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-requested-with': 'heximes-posta' },
    payload: { email, password },
  });
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: firstSetCookie(res), csrf: res.json().csrfToken as string, email };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Heximes Mail API', () => {
  let app: FastifyInstance;
  let info: Auth;

  beforeEach(async () => {
    app = await buildApp({
      config: testConfig,
      provider: new FakeMailProvider({ newMailIntervalMs: 0 }),
      commerce: createFakeCommerceProvider(),
    });
    info = await login(app, 'info@yesilvadi.com', 'demo1234');
  });

  afterEach(async () => {
    await app.close();
  });

  describe('giriş ekranından sunucu ayarları', () => {
    const csrfOnly = { 'x-requested-with': 'heximes-posta' };
    const server = {
      imap: { host: 'imap.gmail.com', port: 993, secure: true },
      smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
    };

    it('meta, özel sunucu desteğini ve varsayılan sunucuyu bildirir', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/meta' });
      expect(res.json()).toMatchObject({
        customServers: true,
        defaultServer: { imap: { host: 'imap.ornek.com' }, smtp: { host: 'smtp.ornek.com' } },
      });
    });

    it('kullanıcının girdiği sunucu oturuma bağlanır ve oturum bilgisinde görünür', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: csrfOnly,
        payload: { email: 'destek@yesilvadi.com', password: 'demo1234', server },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().accounts[0].server).toEqual({ imap: 'imap.gmail.com', smtp: 'smtp.gmail.com' });
    });

    it('iç ağ adresleri ve posta dışı portlar girişte reddedilir', async () => {
      const bad = [
        { ...server, imap: { host: '127.0.0.1', port: 993, secure: true } },
        { ...server, imap: { host: 'localhost', port: 993, secure: true } },
        { ...server, smtp: { host: 'smtp.gmail.com', port: 6379, secure: false } },
      ];
      for (const s of bad) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: csrfOnly,
          payload: { email: 'destek@yesilvadi.com', password: 'demo1234', server: s },
        });
        expect(res.statusCode, JSON.stringify(s)).toBe(400);
      }
    });

    it('özel sunucu kapalıysa sunucu ayarı kabul edilmez', async () => {
      const locked = await buildApp({
        config: { ...testConfig, allowCustomServers: false },
        provider: new FakeMailProvider({ newMailIntervalMs: 0 }),
      });
      try {
        const meta = await locked.inject({ method: 'GET', url: '/api/meta' });
        expect(meta.json().customServers).toBe(false);
        const res = await locked.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: csrfOnly,
          payload: { email: 'destek@yesilvadi.com', password: 'demo1234', server },
        });
        expect(res.statusCode).toBe(400);
      } finally {
        await locked.close();
      }
    });

    it('varsayılan sunucu yoksa sunucu ayarı olmadan giriş açıklayıcı hata verir', async () => {
      const bare = await buildApp({
        config: { ...testConfig, imap: { ...testConfig.imap, host: '' }, smtp: { ...testConfig.smtp, host: '' } },
        provider: new FakeMailProvider({ newMailIntervalMs: 0 }),
      });
      try {
        const meta = await bare.inject({ method: 'GET', url: '/api/meta' });
        expect(meta.json().defaultServer).toBeNull();
        const res = await bare.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: csrfOnly,
          payload: { email: 'destek@yesilvadi.com', password: 'demo1234' },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.message).toMatch(/Sunucu ayarları/);
      } finally {
        await bare.close();
      }
    });
  });

  describe('kimlik doğrulama ve oturum', () => {
    it('girişte __Host- çerezini HttpOnly, Secure, SameSite=Strict ve Path=/ ile verir', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'heximes-posta' },
        payload: { email: 'info@yesilvadi.com', password: 'demo1234' },
      });
      expect(res.statusCode).toBe(200);
      const setCookie = String(res.headers['set-cookie']);
      expect(setCookie).toMatch(/^__Host-hp_session=/);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('SameSite=Strict');
      expect(setCookie).toContain('Path=/');
      expect(setCookie).not.toContain('Domain=');
      expect(res.json().accounts).toEqual([
        { id: accountIdFor('info@yesilvadi.com'), email: 'info@yesilvadi.com', mustChangePassword: false },
      ]);
      expect(typeof res.json().csrfToken).toBe('string');
    });

    it('yanlış şifre ile bilinmeyen hesap aynı genel hatayı döndürür', async () => {
      const wrong = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'heximes-posta' },
        payload: { email: 'info@yesilvadi.com', password: 'yanlis-sifre' },
      });
      const unknown = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'heximes-posta' },
        payload: { email: 'olmayan@yesilvadi.com', password: 'yanlis-sifre' },
      });
      expect(wrong.statusCode).toBe(401);
      expect(unknown.statusCode).toBe(401);
      expect(wrong.json()).toEqual({ error: { code: 'INVALID_CREDENTIALS', message: 'E-posta veya şifre hatalı.' } });
      expect(unknown.json()).toEqual(wrong.json());
    });

    it('çerez olmadan korumalı uçlar 401 döndürür', async () => {
      for (const url of ['/api/auth/session', '/api/folders', '/api/conversations', '/api/settings', '/api/sessions']) {
        const res = await app.inject({ method: 'GET', url });
        expect(res.statusCode, url).toBe(401);
      }
      const post = await app.inject({
        method: 'POST',
        url: '/api/messages/flags',
        headers: { 'x-requested-with': 'heximes-posta' },
        payload: { ids: ['x'], seen: true },
      });
      expect(post.statusCode).toBe(401);
    });

    it('oturum bilgisi çerezle döner, çıkışta geçersizleşir', async () => {
      const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: info.cookie } });
      expect(session.statusCode).toBe(200);
      expect(session.json().accounts[0].email).toBe('info@yesilvadi.com');
      expect(session.json().provider).toBe('test');

      const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: mutHeaders(info) });
      expect(out.statusCode).toBe(200);
      const after = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: info.cookie } });
      expect(after.statusCode).toBe(401);
    });

    it('oturum yönetimi: diğer oturumlar listelenir ve iptal edilebilir', async () => {
      const second = await login(app, 'info@yesilvadi.com', 'demo1234');
      const list = await app.inject({ method: 'GET', url: '/api/sessions', headers: { cookie: second.cookie } });
      expect(list.statusCode).toBe(200);
      const items = list.json().items as { id: string; current: boolean }[];
      expect(items.length).toBeGreaterThanOrEqual(2);
      expect(items.filter((i) => i.current)).toHaveLength(1);
      const other = items.find((i) => !i.current)!;
      const del = await app.inject({ method: 'DELETE', url: `/api/sessions/${other.id}`, headers: mutHeaders(second) });
      expect(del.statusCode).toBe(200);
      const revoked = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: info.cookie } });
      expect(revoked.statusCode).toBe(401);
    });

    it('ilk girişte şifre değiştirme zorunludur', async () => {
      const yeni = await login(app, 'yeni@yesilvadi.com', 'ilk-giris-2026');
      const blocked = await app.inject({ method: 'GET', url: '/api/folders', headers: { cookie: yeni.cookie } });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().error.code).toBe('PASSWORD_CHANGE_REQUIRED');

      const same = await app.inject({
        method: 'POST',
        url: '/api/auth/change-password',
        headers: mutHeaders(yeni),
        payload: { currentPassword: 'ilk-giris-2026', newPassword: 'ilk-giris-2026', confirmPassword: 'ilk-giris-2026' },
      });
      expect(same.statusCode).toBe(400);
      const wrongCurrent = await app.inject({
        method: 'POST',
        url: '/api/auth/change-password',
        headers: mutHeaders(yeni),
        payload: { currentPassword: 'yanlis-sifre-1', newPassword: 'yeni-sifre-2026', confirmPassword: 'yeni-sifre-2026' },
      });
      expect(wrongCurrent.statusCode).toBe(400);
      const ok = await app.inject({
        method: 'POST',
        url: '/api/auth/change-password',
        headers: mutHeaders(yeni),
        payload: { currentPassword: 'ilk-giris-2026', newPassword: 'yeni-sifre-2026', confirmPassword: 'yeni-sifre-2026' },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().accounts[0].mustChangePassword).toBe(false);
      const allowed = await app.inject({ method: 'GET', url: '/api/folders', headers: { cookie: yeni.cookie } });
      expect(allowed.statusCode).toBe(200);
      const oldPass = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'heximes-posta' },
        payload: { email: 'yeni@yesilvadi.com', password: 'ilk-giris-2026' },
      });
      expect(oldPass.statusCode).toBe(401);
    });
  });

  describe('CSRF ve istek doğrulama', () => {
    it('özel başlık olmadan değiştiren istek reddedilir', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/messages/flags',
        headers: { cookie: info.cookie, 'x-csrf-token': info.csrf },
        payload: { ids: ['x'], seen: true },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('CSRF');
    });

    it('CSRF belirteci olmadan veya yanlışken değiştiren istek reddedilir', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/messages/archive',
        headers: { cookie: info.cookie, 'x-requested-with': 'heximes-posta' },
        payload: { ids: ['x'] },
      });
      expect(res.statusCode).toBe(403);
      const bad = await app.inject({
        method: 'POST',
        url: '/api/messages/archive',
        headers: { cookie: info.cookie, 'x-requested-with': 'heximes-posta', 'x-csrf-token': 'yanlis' },
        payload: { ids: ['x'] },
      });
      expect(bad.statusCode).toBe(403);
    });

    it('farklı Origin başlığıyla gelen değiştiren istek reddedilir', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'heximes-posta', origin: 'https://kotu.example' },
        payload: { email: 'info@yesilvadi.com', password: 'demo1234' },
      });
      expect(res.statusCode).toBe(403);
    });

    it('giriş için de özel başlık zorunludur', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'info@yesilvadi.com', password: 'demo1234' },
      });
      expect(res.statusCode).toBe(403);
    });

    it('API yanıtları güvenlik başlıkları ve no-store içerir', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/folders', headers: { cookie: info.cookie } });
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-frame-options']).toBe('DENY');
    });

    it('başarısız giriş denemeleri hesap ve IP başına sınırlanır', async () => {
      const email = 'kilit@example.com';
      let last = 0;
      for (let i = 0; i < 8; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-requested-with': 'heximes-posta' },
          payload: { email, password: 'yanlis-sifre' },
        });
        last = res.statusCode;
      }
      expect(last).toBe(401);
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'heximes-posta' },
        payload: { email, password: 'yanlis-sifre' },
      });
      expect(blocked.statusCode).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(blocked.json().error.message).toMatch(/Çok fazla giriş denemesi/);
    });
  });

  describe('posta okuma ve kullanıcılar arası izolasyon', () => {
    it('klasörleri, konuşmaları ve ileti ayrıntısını döndürür', async () => {
      const folders = await app.inject({ method: 'GET', url: '/api/folders', headers: { cookie: info.cookie } });
      expect(folders.statusCode).toBe(200);
      const names = (folders.json().items as { name: string }[]).map((f) => f.name);
      expect(names).toEqual(expect.arrayContaining(['Gelen', 'Yıldızlı', 'Taslak', 'Gönderilen', 'Arşiv', 'Spam', 'Çöp', 'Siparişler', 'İadeler', 'Toptan', 'Arşiv 2025', 'Faturalar']));

      const list = await app.inject({ method: 'GET', url: '/api/conversations?folder=inbox', headers: { cookie: info.cookie } });
      expect(list.statusCode).toBe(200);
      const items = list.json().items as { id: string; subject: string; messageCount: number; latest: { id: string } }[];
      expect(items.length).toBeGreaterThan(0);
      expect(list.json().nextCursor).toBeTruthy();

      const conv = await app.inject({ method: 'GET', url: `/api/conversations/${encodeURIComponent(items[0]!.id)}`, headers: { cookie: info.cookie } });
      expect(conv.statusCode).toBe(200);
      expect(conv.json().messages.length).toBeGreaterThan(0);
    });

    it('Siparişler ve İadeler sanal etiket klasörleri yalnız etiketlileri döndürür', async () => {
      const folders = await app.inject({ method: 'GET', url: '/api/folders', headers: { cookie: info.cookie } });
      const items = folders.json().items as { id: string; kind: string; group: string }[];
      const ids = items.map((f) => f.id);
      expect(ids.indexOf('__siparis__')).toBe(ids.indexOf('sent') + 1);
      expect(items.find((f) => f.id === '__iade__')).toMatchObject({ kind: 'label', group: 'Etiketler' });

      for (const [folder, label] of [['__siparis__', 'siparis'], ['__iade__', 'iade']] as const) {
        const first = await app.inject({ method: 'GET', url: `/api/conversations?folder=${folder}&limit=5`, headers: { cookie: info.cookie } });
        expect(first.statusCode).toBe(200);
        const page = first.json() as { items: { id: string; subject: string; folderId: string }[]; nextCursor: string | null };
        expect(page.items.length).toBe(5);
        expect(page.nextCursor).toBeTruthy();
        expect(page.items.every((c) => labelForSubject(c.subject) === label && c.folderId === 'inbox')).toBe(true);
        const second = await app.inject({ method: 'GET', url: `/api/conversations?folder=${folder}&limit=5&cursor=${page.nextCursor}`, headers: { cookie: info.cookie } });
        const next = second.json().items as { id: string; subject: string }[];
        expect(next.length).toBeGreaterThan(0);
        expect(next.some((c) => page.items.some((p) => p.id === c.id))).toBe(false);
        expect(next.every((c) => labelForSubject(c.subject) === label)).toBe(true);

        const conv = await app.inject({ method: 'GET', url: `/api/conversations/${encodeURIComponent(page.items[0]!.id)}`, headers: { cookie: info.cookie } });
        expect(conv.statusCode).toBe(200);
        expect(conv.json().messages.length).toBeGreaterThan(0);
      }
    });

    it('sanal klasör taşıma hedefi olarak reddedilir', async () => {
      const list = await app.inject({ method: 'GET', url: '/api/conversations?folder=inbox', headers: { cookie: info.cookie } });
      const target = (list.json().items as { latest: { id: string } }[])[0]!.latest.id;
      for (const folderId of ['__siparis__', '__iade__', '__starred__']) {
        const res = await app.inject({ method: 'POST', url: '/api/messages/move', headers: mutHeaders(info), payload: { ids: [target], folderId } });
        expect(res.statusCode).toBe(400);
      }
    });

    it('başka kullanıcının iletisine erişim reddedilir', async () => {
      const list = await app.inject({ method: 'GET', url: '/api/conversations?folder=inbox', headers: { cookie: info.cookie } });
      const latest = (list.json().items as { latest: { id: string } }[])[0]!;
      const there = await login(app, 'destek@yesilvadi.com', 'demo1234');
      const res = await app.inject({ method: 'GET', url: `/api/messages/${encodeURIComponent(latest.latest.id)}`, headers: { cookie: there.cookie } });
      expect(res.statusCode).toBe(404);
      const convRes = await app.inject({ method: 'GET', url: `/api/conversations/${encodeURIComponent((list.json().items as { id: string }[])[0]!.id)}`, headers: { cookie: there.cookie } });
      // Konuşma kimliği klasör+konu anahtarından türediği için aynı kimlik destek hesabında da olabilir;
      // ancak yalnızca o hesabın kendi (klon) iletilerini içerebilir.
      if (convRes.statusCode === 200) {
        expect(convRes.json().messages.every((m: { id: string }) => m.id.startsWith('d'))).toBe(true);
      } else {
        expect(convRes.statusCode).toBe(404);
      }
      // destek hesabında info hesabının 300 iletisi yoktur
      const thereList = await app.inject({ method: 'GET', url: '/api/conversations?folder=inbox&limit=100', headers: { cookie: there.cookie } });
      expect(thereList.json().items.length).toBeLessThan(30);
    });

    it('arama en az bir ölçüt ister ve sonuç döndürür', async () => {
      const empty = await app.inject({ method: 'GET', url: '/api/search', headers: { cookie: info.cookie } });
      expect(empty.statusCode).toBe(400);
      const badDate = await app.inject({ method: 'GET', url: '/api/search?after=2026-13-99', headers: { cookie: info.cookie } });
      expect(badDate.statusCode).toBe(400);
      const found = await app.inject({ method: 'GET', url: '/api/search?q=kargo', headers: { cookie: info.cookie } });
      expect(found.statusCode).toBe(200);
      expect(found.json().items.length).toBeGreaterThan(0);
    });

    it('toplu bayrak değiştirme, arşivleme ve çöp kutusuna taşıma çalışır', async () => {
      const list = await app.inject({ method: 'GET', url: '/api/conversations?folder=inbox', headers: { cookie: info.cookie } });
      const target = (list.json().items as { latest: { id: string } }[])[0]!.latest.id;
      const star = await app.inject({
        method: 'POST',
        url: '/api/messages/flags',
        headers: mutHeaders(info),
        payload: { ids: [target], starred: true, seen: true },
      });
      expect(star.statusCode, star.body).toBe(200);
      const read = await app.inject({ method: 'GET', url: `/api/messages/${encodeURIComponent(target)}`, headers: { cookie: info.cookie } });
      expect(read.json().starred).toBe(true);
      expect(read.json().unread).toBe(false);

      const archived = await app.inject({ method: 'POST', url: '/api/messages/archive', headers: mutHeaders(info), payload: { ids: [target] } });
      expect(archived.statusCode).toBe(200);
      const archivedList = await app.inject({ method: 'GET', url: '/api/conversations?folder=archive&limit=100', headers: { cookie: info.cookie } });
      const archivedIds = (archivedList.json().items as { latest: { id: string } }[]).flatMap((c) => [c.latest.id]);
      expect(archivedIds).toContain(target);

      const trashed = await app.inject({ method: 'POST', url: '/api/messages/trash', headers: mutHeaders(info), payload: { ids: [target] } });
      expect(trashed.statusCode).toBe(200);
    });

    it('ayarlar okunur ve güncellenir', async () => {
      const initial = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: info.cookie } });
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toMatchObject({ displayName: '', signatureHtml: '', quickReplies: [] });
      const saved = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: mutHeaders(info),
        payload: { signatureHtml: '<p>Yeni imza</p>', quickReplies: [{ id: 'a', title: 'Kısa', body: 'Merhaba {{musteri_adi}}' }], notifications: { desktop: true } },
      });
      expect(saved.statusCode).toBe(200);
      const again = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: info.cookie } });
      expect(again.json().signatureHtml).toBe('<p>Yeni imza</p>');
      expect(again.json().notifications.desktop).toBe(true);
    });

    it('müşteri paneli verisi döndürür, bilinmeyen müşteri null döner', async () => {
      const known = await app.inject({ method: 'GET', url: '/api/customers/ayse.kaya@gmail.com', headers: { cookie: info.cookie } });
      expect(known.statusCode, known.body).toBe(200);
      expect(known.json().customer.name).toBe('Ayşe Kaya');
      const unknown = await app.inject({ method: 'GET', url: '/api/customers/hic-kimse@ornek-musteri.com', headers: { cookie: info.cookie } });
      expect(unknown.statusCode).toBe(200);
      expect(unknown.json().customer).toBeNull();
    });
  });

  describe('gönderme, geri alma ve ekler', () => {
    async function upload(auth: Auth, filename: string, content: Buffer, mime = 'application/pdf') {
      const boundary = '----heximesTestBoundary';
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
        ),
        content,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return app.inject({
        method: 'POST',
        url: '/api/uploads',
        headers: {
          cookie: auth.cookie,
          'x-requested-with': 'heximes-posta',
          'x-csrf-token': auth.csrf,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: body,
      });
    }

    it('ek yüklenir, gönderim geri alınabilir; süre dolunca Gönderilen’e düşer', async () => {
      const up = await upload(info, 'Fatura Özel Ä.pdf', Buffer.from('%PDF-1.4 test içerik'), 'application/pdf');
      expect(up.statusCode, up.body).toBe(200);
      const meta = up.json() as { id: string; filename: string };
      expect(meta.filename).toBe('Fatura Özel Ä.pdf');

      const before = await app.inject({ method: 'GET', url: '/api/conversations?folder=sent&limit=100', headers: { cookie: info.cookie } });
      const beforeCount = (before.json().items as unknown[]).length;

      const send = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: {
          mode: 'new',
          to: [{ name: 'Ayşe Kaya', email: 'ayse.kaya@ornek-musteri.com' }],
          cc: [],
          bcc: [],
          subject: 'Geri alınabilir deneme',
          html: '<p>Merhaba Ayşe</p>',
          text: 'Merhaba Ayşe',
          attachmentIds: [meta.id],
        },
      });
      expect(send.statusCode, send.body).toBe(200);
      const { id } = send.json() as { id: string };

      const cancel = await app.inject({ method: 'POST', url: `/api/sends/${id}/cancel`, headers: mutHeaders(info) });
      expect(cancel.statusCode).toBe(200);
      await sleep(160);
      const cancelled = await app.inject({ method: 'GET', url: '/api/conversations?folder=sent&limit=100', headers: { cookie: info.cookie } });
      expect((cancelled.json().items as unknown[]).length).toBe(beforeCount);

      const send2 = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: {
          mode: 'new',
          to: [{ name: 'Ayşe Kaya', email: 'ayse.kaya@ornek-musteri.com' }],
          subject: 'Gönderilen deneme',
          html: '<p>Merhaba</p>',
          text: 'Merhaba',
          attachmentIds: [meta.id],
        },
      });
      expect(send2.statusCode).toBe(200);
      await sleep(220);
      const after = await app.inject({ method: 'GET', url: '/api/conversations?folder=sent&limit=100', headers: { cookie: info.cookie } });
      const items = after.json().items as { subject: string; latest: { id: string } }[];
      expect(items.length).toBe(beforeCount + 1);
      const sent = items.find((c) => c.subject === 'Gönderilen deneme');
      expect(sent).toBeTruthy();

      // Gönderilen iletinin ayrıntısı: gönderen daima oturum adresi, ek korunmuş
      const detail = await app.inject({ method: 'GET', url: `/api/messages/${encodeURIComponent(sent!.latest.id)}`, headers: { cookie: info.cookie } });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().from.email).toBe('info@yesilvadi.com');
      expect(detail.json().to[0].email).toBe('ayse.kaya@ornek-musteri.com');
      expect(detail.json().attachments[0].filename).toBe('Fatura Özel Ä.pdf');

      const late = await app.inject({ method: 'POST', url: `/api/sends/${id}/cancel`, headers: mutHeaders(info) });
      expect(late.statusCode).toBe(404);
    });

    it('başka kullanıcının gönderimini geri alamaz', async () => {
      const other = await login(app, 'destek@yesilvadi.com', 'demo1234');
      const send = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [{ email: 'a@example.com' }], subject: 'Sahip testi', html: '<p>x</p>', text: 'x' },
      });
      const sendId = send.json().id as string;
      const attempt = await app.inject({ method: 'POST', url: `/api/sends/${sendId}/cancel`, headers: mutHeaders(other) });
      expect(attempt.statusCode).toBe(404);
      await sleep(170);
    });

    it('giden posta doğrulaması: alıcı yok, CRLF başlık, geçersiz adres reddedilir', async () => {
      const noTo = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [], subject: 'x', html: '<p>x</p>', text: 'x' },
      });
      expect(noTo.statusCode).toBe(400);
      const crlf = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [{ email: 'a@example.com' }], subject: 'Deneme\r\nBcc: gizli@kotu.example', html: '<p>x</p>', text: 'x' },
      });
      expect(crlf.statusCode).toBe(400);
      expect(crlf.json().error.message).toContain('Konu satır sonu içeremez.');
      const badAddr = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [{ email: 'duz-adres' }], subject: 'x', html: '<p>x</p>', text: 'x' },
      });
      expect(badAddr.statusCode).toBe(400);
      // Gövdede from alanı gönderilse bile yok sayılır; şema dışı alanlar kullanılmaz.
      const spoof = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: { mode: 'new', from: 'baskasi@kotu.example', to: [{ email: 'a@example.com' }], subject: 'Sahte gönderen denemesi', html: '<p>x</p>', text: 'x' },
      });
      expect(spoof.statusCode).toBe(200);
      await sleep(160);
    });

    it('ek sınırları: 10’dan fazla ek ve 25 MB üzeri yükleme reddedilir', async () => {
      const tooMany = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: {
          mode: 'new',
          to: [{ email: 'a@example.com' }],
          subject: 'Çok ek',
          html: '<p>x</p>',
          text: 'x',
          attachmentIds: Array.from({ length: 11 }, (_, i) => `ek-${i}`),
        },
      });
      expect(tooMany.statusCode).toBe(400);
      expect(tooMany.json().error.message).toContain('En fazla 10 ek');

      const huge = Buffer.alloc(25 * 1024 * 1024 + 1024, 0x41);
      const res = await upload(info, 'buyuk.bin', huge, 'application/octet-stream');
      expect(res.statusCode).toBe(413);
      expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('taslak kaydedilir, güncellenir ve silinir', async () => {
      const save = await app.inject({
        method: 'POST',
        url: '/api/drafts',
        headers: mutHeaders(info),
        payload: { to: [], subject: 'Yeni taslak denemesi', html: '<p>Taslak içerik</p>', text: 'Taslak içerik', attachmentIds: [] },
      });
      expect(save.statusCode, save.body).toBe(200);
      const id = save.json().id as string;
      const detail = await app.inject({ method: 'GET', url: `/api/messages/${encodeURIComponent(id)}`, headers: { cookie: info.cookie } });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().isDraft).toBe(true);
      expect(detail.json().subject).toBe('Yeni taslak denemesi');

      const update = await app.inject({
        method: 'POST',
        url: '/api/drafts',
        headers: mutHeaders(info),
        payload: { draftId: id, to: [{ name: 'Ali', email: 'ali@example.com' }], subject: 'Güncel taslak', html: '<p>Güncel</p>', text: 'Güncel', attachmentIds: [] },
      });
      expect(update.statusCode, update.body).toBe(200);
      const updated = await app.inject({ method: 'GET', url: `/api/messages/${encodeURIComponent(update.json().id)}`, headers: { cookie: info.cookie } });
      expect(updated.json().subject).toBe('Güncel taslak');

      const del = await app.inject({ method: 'DELETE', url: `/api/drafts/${encodeURIComponent(update.json().id)}`, headers: mutHeaders(info) });
      expect(del.statusCode).toBe(200);
    });

    it('ek indirme ve önizleme uçları güvenli başlıklar döndürür', async () => {
      const list = await app.inject({ method: 'GET', url: '/api/conversations?folder=inbox&limit=100', headers: { cookie: info.cookie } });
      const pickle = (list.json().items as { latest: { id: string; hasAttachments: boolean } }[]).find((c) => c.latest.hasAttachments);
      expect(pickle).toBeTruthy();
      const detail = await app.inject({ method: 'GET', url: `/api/messages/${encodeURIComponent(pickle!.latest.id)}`, headers: { cookie: info.cookie } });
      const att = (detail.json().attachments as { id: string; filename: string; inline: boolean }[]).find((a) => !a.inline);
      expect(att).toBeTruthy();
      const dl = await app.inject({
        method: 'GET',
        url: `/api/messages/${encodeURIComponent(pickle!.latest.id)}/attachments/${att!.id}/download`,
        headers: { cookie: info.cookie },
      });
      expect(dl.statusCode).toBe(200);
      expect(dl.headers['content-type']).toBe('application/octet-stream');
      expect(String(dl.headers['content-disposition'])).toMatch(/^attachment; filename=".*"; filename\*=UTF-8''/);
      expect(dl.headers['x-content-type-options']).toBe('nosniff');

      const prev = await app.inject({
        method: 'GET',
        url: `/api/messages/${encodeURIComponent(pickle!.latest.id)}/attachments/${att!.id}/preview`,
        headers: { cookie: info.cookie },
      });
      // PDF ise güvenli önizleme; değilse 415
      if (prev.statusCode === 200) {
        expect(prev.headers['content-type']).toBe('application/pdf');
        expect(prev.headers['content-disposition']).toBe('inline');
        expect(prev.headers['content-security-policy']).toBe('sandbox');
      } else {
        expect(prev.statusCode).toBe(415);
      }
    });

    it('uzak görseller yalnızca güvenli adreslerden sunucu üzerinden alınır', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/messages/olmayan/remote-images',
        headers: mutHeaders(info),
        payload: {},
      });
      expect(res.statusCode).toBe(404);
      // Özel başlık olmadan değiştiren her istek CSRF denetiminde reddedilir.
      const unauth = await app.inject({ method: 'POST', url: '/api/messages/x/remote-images', payload: {} });
      expect(unauth.statusCode).toBe(403);
      const unauthWithHeader = await app.inject({ method: 'POST', url: '/api/messages/x/remote-images', headers: { 'x-requested-with': 'heximes-posta' }, payload: {} });
      expect(unauthWithHeader.statusCode).toBe(401);
    });
  });

  describe('uçtan uca şifreleme (OpenPGP)', () => {
    const pass = 'cok-gizli-parola-1';
    const makeKey = (email: string, passphrase?: string) =>
      openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email }], passphrase, format: 'armored' });

    it('yalnız kilitli ve oturum adresine ait anahtar çiftini kabul eder', async () => {
      const own = await makeKey('info@yesilvadi.com', pass);
      const unlocked = await makeKey('info@yesilvadi.com');
      const foreign = await makeKey('baska@ornek.com', pass);

      const plain = await app.inject({ method: 'PUT', url: '/api/pgp/key', headers: mutHeaders(info), payload: { publicKey: unlocked.publicKey, privateKey: unlocked.privateKey } });
      expect(plain.statusCode).toBe(400);
      expect(plain.json().error.message).toMatch(/parolayla korunmuyor/);

      const wrong = await app.inject({ method: 'PUT', url: '/api/pgp/key', headers: mutHeaders(info), payload: { publicKey: foreign.publicKey, privateKey: foreign.privateKey } });
      expect(wrong.statusCode).toBe(400);

      const mismatch = await app.inject({ method: 'PUT', url: '/api/pgp/key', headers: mutHeaders(info), payload: { publicKey: own.publicKey, privateKey: foreign.privateKey } });
      expect(mismatch.statusCode).toBe(400);

      const ok = await app.inject({ method: 'PUT', url: '/api/pgp/key', headers: mutHeaders(info), payload: { publicKey: own.publicKey, privateKey: own.privateKey } });
      expect(ok.statusCode, ok.body).toBe(200);
      const got = await app.inject({ method: 'GET', url: '/api/pgp/key', headers: { cookie: info.cookie } });
      expect(got.json().key.fingerprint).toHaveLength(40);

      // Başka kullanıcı bu anahtarı göremez
      const other = await login(app, 'destek@yesilvadi.com', 'demo1234');
      const otherKey = await app.inject({ method: 'GET', url: '/api/pgp/key', headers: { cookie: other.cookie } });
      expect(otherKey.json().key).toBeNull();
    });

    it('kişi anahtarı ekler, aramada önce kayıtlı anahtarı döndürür, özel anahtarı reddeder', async () => {
      const contact = await makeKey('ayse.kaya@ornek-musteri.com');
      const priv = await app.inject({ method: 'POST', url: '/api/pgp/contacts', headers: mutHeaders(info), payload: { publicKey: contact.privateKey } });
      expect(priv.statusCode).toBe(400);
      const add = await app.inject({ method: 'POST', url: '/api/pgp/contacts', headers: mutHeaders(info), payload: { publicKey: contact.publicKey } });
      expect(add.statusCode, add.body).toBe(200);
      const lookup = await app.inject({ method: 'POST', url: '/api/pgp/lookup', headers: mutHeaders(info), payload: { emails: ['Ayse.Kaya@ornek-musteri.com'] } });
      expect(lookup.json().items[0]).toMatchObject({ email: 'ayse.kaya@ornek-musteri.com', source: 'kisi' });
      const fp = add.json().key.fingerprint as string;
      const del = await app.inject({ method: 'DELETE', url: `/api/pgp/contacts/${fp}`, headers: mutHeaders(info) });
      expect(del.statusCode).toBe(200);
      const list = await app.inject({ method: 'GET', url: '/api/pgp/contacts', headers: { cookie: info.cookie } });
      expect(list.json().items).toHaveLength(0);
    });

    it('şifreli gönderimde düz içerik kabul etmez; şifreli parçayı olduğu gibi iletir', async () => {
      const armored = '-----BEGIN PGP MESSAGE-----\n\nwV4DAAAAAAAAAAASAQdA\n-----END PGP MESSAGE-----\n';
      const mixed = await app.inject({
        method: 'POST',
        url: '/api/send-encrypted',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [{ email: 'a@example.com' }], subject: 'Şifreli', html: '<p>sızıntı</p>', text: 'sızıntı', encrypted: armored },
      });
      expect(mixed.statusCode).toBe(400);
      const bad = await app.inject({
        method: 'POST',
        url: '/api/send-encrypted',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [{ email: 'a@example.com' }], subject: 'Şifreli', encrypted: 'düz metin' },
      });
      expect(bad.statusCode).toBe(400);
      const ok = await app.inject({
        method: 'POST',
        url: '/api/send-encrypted',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [{ email: 'a@example.com' }], subject: 'Şifreli konu', encrypted: armored },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      // Şifreli parça normal uçtan gönderilemez; normal uç büyük gövde kabul etmez.
      const wrongRoute = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: mutHeaders(info),
        payload: { mode: 'new', to: [{ email: 'a@example.com' }], subject: 'x', encrypted: armored },
      });
      expect(wrongRoute.statusCode).toBe(400);
      const big = await app.inject({
        method: 'POST',
        url: '/api/send',
        headers: { ...mutHeaders(info), 'content-type': 'application/json' },
        payload: JSON.stringify({ mode: 'new', to: [{ email: 'a@example.com' }], subject: 'x', text: 'a'.repeat(7 * 1024 * 1024) }),
      });
      expect(big.statusCode).toBe(413);
      await sleep(220);
      const sent = await app.inject({ method: 'GET', url: '/api/conversations?folder=sent&limit=100', headers: { cookie: info.cookie } });
      const item = (sent.json().items as { subject: string; latest: { id: string } }[]).find((c) => c.subject === 'Şifreli konu');
      const detail = await app.inject({ method: 'GET', url: `/api/messages/${encodeURIComponent(item!.latest.id)}`, headers: { cookie: info.cookie } });
      expect(detail.json().text).toContain('-----BEGIN PGP MESSAGE-----');
      expect(detail.json().html ?? '').toBe('');
    });
  });

  it('uzun konu ve adresli konuşma kimliği yönlendiricide kaybolmaz', async () => {
    const id = encodeConversationId('inbox', threadKeyFor('ş'.repeat(120), '', '', `${'a'.repeat(60)}@${'b'.repeat(60)}.com`));
    const res = await app.inject({ method: 'GET', url: `/api/conversations/${encodeURIComponent(id)}`, headers: { cookie: info.cookie } });
    expect(id.length).toBeGreaterThan(300);
    expect(res.json().error.message).toBe('Konuşma bulunamadı.');
  });

  describe('kötüye kullanım sınırları', () => {
    it('anahtar aramasında istek başına üst sınır uygular', async () => {
      const emails = Array.from({ length: 21 }, (_, i) => `kisi${i}@ornek.invalid`);
      const res = await app.inject({ method: 'POST', url: '/api/pgp/lookup', headers: mutHeaders(info), payload: { emails } });
      expect(res.statusCode).toBe(400);
    });

    it('bir IP kendi denemeleriyle başka IPden gelen girişi kilitleyemez', async () => {
      const attempt = (ip: string, password: string) =>
        app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-requested-with': 'heximes-posta' },
          payload: { email: 'destek@yesilvadi.com', password },
          remoteAddress: ip,
        });
      for (let i = 0; i < 8; i += 1) await attempt('203.0.113.9', 'yanlis-sifre');
      expect((await attempt('203.0.113.9', 'yanlis-sifre')).statusCode).toBe(429);
      expect((await attempt('198.51.100.7', 'demo1234')).statusCode).toBe(200);
    });
  });
});
