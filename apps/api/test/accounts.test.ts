import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { MailProvider } from '@heximes/shared';
import { buildApp } from '../src/app';
import { testConfig } from './support/config';
import { accountIdFor, connectionKey } from '../src/lib/account';
import { sha256Hex } from '../src/lib/crypto';
import { createMemoryStores } from '../src/stores/memory';
import type { Stores } from '../src/stores';
import { FakeMailProvider } from './support/fake-mail/provider';


const CSRF = { 'x-requested-with': 'heximes-posta' };
const INFO = 'info@yesilvadi.com';
const DESTEK = 'destek@yesilvadi.com';

interface Auth {
  cookie: string;
  csrf: string;
  sid: string;
}

function authFrom(res: LightMyRequestResponse): Auth {
  const raw = res.headers['set-cookie'];
  const first = String(Array.isArray(raw) ? raw[0] : raw).split(';')[0] ?? '';
  const token = first.split('=')[1] ?? '';
  return { cookie: first, csrf: res.json().csrfToken as string, sid: sha256Hex(token) };
}

const mut = (a: Auth, hesap?: string) => ({
  cookie: a.cookie,
  ...CSRF,
  'x-csrf-token': a.csrf,
  ...(hesap ? { 'x-hp-account': hesap } : {}),
});
const get = (a: Auth, hesap?: string) => ({ cookie: a.cookie, ...(hesap ? { 'x-hp-account': hesap } : {}) });

describe('çoklu hesap', () => {
  let app: FastifyInstance;
  let stores: Stores;

  const login = async (email = INFO, password = 'demo1234'): Promise<Auth> => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: CSRF, payload: { email, password } });
    expect(res.statusCode, res.body).toBe(200);
    return authFrom(res);
  };
  /** Oturuma hesap ekler; oturum anahtarı döndüğü için yeni Auth verir. */
  const add = async (a: Auth, email: string, password = 'demo1234'): Promise<{ auth: Auth; res: LightMyRequestResponse }> => {
    const res = await app.inject({ method: 'POST', url: '/api/accounts', headers: mut(a), payload: { email, password } });
    return { auth: res.statusCode === 200 ? authFrom(res) : a, res };
  };
  const twoAccounts = async (): Promise<Auth> => (await add(await login(INFO), DESTEK)).auth;

  beforeEach(async () => {
    stores = createMemoryStores();
    app = await buildApp({
      config: testConfig,
      provider: new FakeMailProvider({ newMailIntervalMs: 0 }),
      stores,
    });
  });
  afterEach(async () => {
    await app.close();
  });

  describe('sırlar ve hesap çözümleme', () => {
    it('aynı e-postayı iddia eden iki oturum sırları paylaşmaz', async () => {
      const a = await login(INFO);
      const b = await login(INFO);
      expect(a.sid).not.toBe(b.sid);
      expect(await stores.credentials.get(a.sid, INFO)).toMatchObject({ password: 'demo1234' });
      expect(await stores.credentials.get(b.sid, INFO)).toMatchObject({ password: 'demo1234' });
      // Üçüncü bir oturum kimliği, yalnız e-postayı bilerek hiçbir sırra ulaşamaz.
      expect(await stores.credentials.get('baska-oturum', INFO)).toBeNull();
      // Bir oturumu bitirmek öbürünün sırrını silmez.
      await app.inject({ method: 'POST', url: '/api/auth/logout', headers: mut(a) });
      expect(await stores.credentials.get(a.sid, INFO)).toBeNull();
      expect(await stores.credentials.get(b.sid, INFO)).not.toBeNull();
    });

    it('oturumda olmayan hesap kimliği 403 ACCOUNT_NOT_IN_SESSION verir', async () => {
      const a = await login(INFO);
      for (const id of [accountIdFor(DESTEK), 'x'.repeat(16)]) {
        const res = await app.inject({ method: 'GET', url: '/api/folders', headers: get(a, id) });
        expect(res.statusCode, id).toBe(403);
        expect(res.json().error.code).toBe('ACCOUNT_NOT_IN_SESSION');
      }
      const empty = await app.inject({ method: 'GET', url: '/api/folders', headers: { cookie: a.cookie, 'x-hp-account': '' } });
      expect(empty.statusCode).toBe(403);
    });

    it('iki hesapta kimlik verilmezse 400; tek hesapta gerekmez', async () => {
      const a = await twoAccounts();
      const res = await app.inject({ method: 'GET', url: '/api/folders', headers: get(a) });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('ACCOUNT_REQUIRED');
      const ok = await app.inject({ method: 'GET', url: '/api/folders', headers: get(a, accountIdFor(INFO)) });
      expect(ok.statusCode).toBe(200);
      const single = await login(INFO);
      expect((await app.inject({ method: 'GET', url: '/api/folders', headers: get(single) })).statusCode).toBe(200);
    });

    it('başlık ve sorgu parametresi farklıysa 400; aynıysa kabul', async () => {
      const a = await twoAccounts();
      const [x, y] = [accountIdFor(INFO), accountIdFor(DESTEK)];
      const bad = await app.inject({ method: 'GET', url: `/api/folders?hesap=${y}`, headers: get(a, x) });
      expect(bad.statusCode).toBe(400);
      const same = await app.inject({ method: 'GET', url: `/api/folders?hesap=${x}`, headers: get(a, x) });
      expect(same.statusCode).toBe(200);
      const queryOnly = await app.inject({ method: 'GET', url: `/api/folders?hesap=${y}`, headers: get(a) });
      expect(queryOnly.statusCode).toBe(200);
    });
  });

  describe('hesap ekleme ve çıkarma', () => {
    it('hesap ekler, oturum anahtarını ve CSRF belirtecini yeniler', async () => {
      const a = await login(INFO);
      const { auth: b, res } = await add(a, DESTEK);
      expect(res.statusCode, res.body).toBe(200);
      expect(b.cookie).not.toBe(a.cookie);
      expect(b.csrf).not.toBe(a.csrf);
      expect(res.json().accounts.map((x: { email: string }) => x.email)).toEqual([INFO, DESTEK]);
      // Eski çerez artık geçersiz, yenisi iki hesabı da görür.
      expect((await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: a.cookie } })).statusCode).toBe(401);
      const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: b.cookie } });
      expect(session.json().accounts).toHaveLength(2);
      // Sırlar yeni oturum kimliğine taşındı, eskisi silindi.
      expect(await stores.credentials.get(b.sid, INFO)).not.toBeNull();
      expect(await stores.credentials.get(b.sid, DESTEK)).not.toBeNull();
      expect(await stores.credentials.get(a.sid, INFO)).toBeNull();
    });

    it('aynı hesabı yeniden eklemek çoğaltmaz, şifreyi günceller', async () => {
      const a = await login(INFO);
      const { auth: b, res } = await add(a, INFO);
      expect(res.statusCode).toBe(200);
      expect(res.json().accounts).toHaveLength(1);
      expect(await stores.credentials.get(b.sid, INFO)).toMatchObject({ password: 'demo1234' });
    });

    it('yanlış şifreyle ekleme genel hatayı verir ve oturumu bozmaz', async () => {
      const a = await login(INFO);
      const { res } = await add(a, DESTEK, 'yanlis');
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: { code: 'INVALID_CREDENTIALS', message: 'E-posta veya şifre hatalı.' } });
      expect((await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: a.cookie } })).statusCode).toBe(200);
    });

    it('en fazla 10 hesap eklenebilir', async () => {
      const stub = { kind: 'test', login: async () => ({ mustChangePassword: false }) } as unknown as MailProvider;
      const many = await buildApp({ config: testConfig, provider: stub, stores: createMemoryStores() });
      try {
        let auth: Auth | null = null;
        for (let i = 1; i <= 10; i += 1) {
          const res: LightMyRequestResponse = await many.inject({
            method: 'POST',
            url: auth ? '/api/accounts' : '/api/auth/login',
            headers: auth ? mut(auth) : CSRF,
            payload: { email: `kisi${i}@ornek.com`, password: 'x1' },
          });
          expect(res.statusCode, `${i}: ${res.body}`).toBe(200);
          auth = authFrom(res);
        }
        const eleventh = await many.inject({
          method: 'POST',
          url: '/api/accounts',
          headers: mut(auth!),
          payload: { email: 'kisi11@ornek.com', password: 'x1' },
        });
        expect(eleventh.statusCode).toBe(400);
        // Var olan hesabı yenilemek sınırda da çalışır.
        const again = await many.inject({
          method: 'POST',
          url: '/api/accounts',
          headers: mut(auth!),
          payload: { email: 'kisi3@ornek.com', password: 'x1' },
        });
        expect(again.statusCode).toBe(200);
        expect(again.json().accounts).toHaveLength(10);
      } finally {
        await many.close();
      }
    });

    it('giriş hız sınırı /api/accounts için de geçerlidir', async () => {
      const a = await login(INFO);
      let last = 0;
      for (let i = 0; i < 8; i += 1) last = (await add(a, 'kilit@example.com', 'yanlis')).res.statusCode;
      expect(last).toBe(401);
      const blocked = await add(a, 'kilit@example.com', 'yanlis');
      expect(blocked.res.statusCode).toBe(429);
      expect(Number(blocked.res.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('bir hesabı çıkarmak diğerlerini korur; sonuncusu çıkış sayılır', async () => {
      const a = await twoAccounts();
      const [x, y] = [accountIdFor(INFO), accountIdFor(DESTEK)];
      const del = await app.inject({ method: 'DELETE', url: `/api/accounts/${x}`, headers: mut(a) });
      expect(del.json()).toMatchObject({ ok: true, ended: false });
      expect(await stores.credentials.get(a.sid, INFO)).toBeNull();
      expect(await stores.credentials.get(a.sid, DESTEK)).not.toBeNull();
      // Çıkarılan hesaba artık erişilemez, kalan hesap tek olduğundan kimliksiz de çalışır.
      expect((await app.inject({ method: 'GET', url: '/api/folders', headers: get(a, x) })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url: '/api/folders', headers: get(a) })).statusCode).toBe(200);
      const last = await app.inject({ method: 'DELETE', url: `/api/accounts/${y}`, headers: mut(a) });
      expect(last.json()).toMatchObject({ ended: true });
      expect((await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: a.cookie } })).statusCode).toBe(401);
      expect(await stores.credentials.get(a.sid, DESTEK)).toBeNull();
    });

    it('oturumda olmayan hesabı çıkarmak 403 verir', async () => {
      const a = await login(INFO);
      const res = await app.inject({ method: 'DELETE', url: `/api/accounts/${accountIdFor(DESTEK)}`, headers: mut(a) });
      expect(res.statusCode).toBe(403);
    });

    it('çıkış tüm hesapların sırlarını siler', async () => {
      const a = await twoAccounts();
      const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: mut(a) });
      expect(out.statusCode).toBe(200);
      expect(await stores.credentials.get(a.sid, INFO)).toBeNull();
      expect(await stores.credentials.get(a.sid, DESTEK)).toBeNull();
      expect(await stores.sessions.get(a.sid)).toBeNull();
    });

    it('şifre değişince hesap yalnız diğer oturumlardan çıkar', async () => {
      const other = await login('yeni@yesilvadi.com', 'ilk-giris-2026');
      const a = await add(await login(INFO), 'yeni@yesilvadi.com', 'ilk-giris-2026');
      const mine = a.auth;
      const yeni = accountIdFor('yeni@yesilvadi.com');
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/change-password',
        headers: mut(mine, yeni),
        payload: { currentPassword: 'ilk-giris-2026', newPassword: 'yeni-sifre-2026', confirmPassword: 'yeni-sifre-2026' },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().accounts.find((x: { id: string }) => x.id === yeni).mustChangePassword).toBe(false);
      // Diğer cihazın tek hesabı çıkarıldığı için oturumu da bitti; benim oturumumda iki hesap duruyor.
      expect((await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: other.cookie } })).statusCode).toBe(401);
      const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: mine.cookie } });
      expect(session.json().accounts).toHaveLength(2);
      expect(await stores.credentials.get(mine.sid, 'yeni@yesilvadi.com')).toMatchObject({ password: 'yeni-sifre-2026' });
    });

    it('şifre değişince başka cihazdaki diğer hesaplar korunur', async () => {
      const dev2 = await add(await login('yeni@yesilvadi.com', 'ilk-giris-2026'), INFO);
      const dev1 = await login('yeni@yesilvadi.com', 'ilk-giris-2026');
      const yeni = accountIdFor('yeni@yesilvadi.com');
      await app.inject({
        method: 'POST',
        url: '/api/auth/change-password',
        headers: mut(dev1, yeni),
        payload: { currentPassword: 'ilk-giris-2026', newPassword: 'yeni-sifre-2026', confirmPassword: 'yeni-sifre-2026' },
      });
      const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: dev2.auth.cookie } });
      expect(session.statusCode).toBe(200);
      expect(session.json().accounts.map((x: { email: string }) => x.email)).toEqual([INFO]);
    });

    it('şifresi değiştirilmesi gereken hesap yalnız kendisini kilitler', async () => {
      const a = await add(await login(INFO), 'yeni@yesilvadi.com', 'ilk-giris-2026');
      const blocked = await app.inject({ method: 'GET', url: '/api/folders', headers: get(a.auth, accountIdFor('yeni@yesilvadi.com')) });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().error.code).toBe('PASSWORD_CHANGE_REQUIRED');
      const fine = await app.inject({ method: 'GET', url: '/api/folders', headers: get(a.auth, accountIdFor(INFO)) });
      expect(fine.statusCode).toBe(200);
    });

    it('cihaz oturumunu sonlandırmak yalnız o hesabı o oturumdan çıkarır', async () => {
      // Cihaz B'de iki hesap var, cihaz A'da yalnız INFO.
      const devB = await add(await login(INFO), DESTEK);
      const devA = await login(INFO);
      const x = accountIdFor(INFO);
      const list = await app.inject({ method: 'GET', url: '/api/sessions', headers: get(devA, x) });
      const items = list.json().items as { id: string; current: boolean }[];
      expect(items.map((i) => i.id).sort()).toEqual([devA.sid, devB.auth.sid].sort());
      const del = await app.inject({ method: 'DELETE', url: `/api/sessions/${devB.auth.sid}`, headers: mut(devA, x) });
      expect(del.statusCode).toBe(200);
      // Cihaz B'de DESTEK hâlâ açık, INFO gitti.
      const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: devB.auth.cookie } });
      expect(session.statusCode).toBe(200);
      expect(session.json().accounts.map((y: { email: string }) => y.email)).toEqual([DESTEK]);
      expect(await stores.credentials.get(devB.auth.sid, INFO)).toBeNull();
      expect(await stores.credentials.get(devB.auth.sid, DESTEK)).not.toBeNull();
      // Boşalan oturum silinir: DESTEK'i de çıkaran ikinci cihaz oturumu biter.
      const last = await app.inject({ method: 'DELETE', url: `/api/accounts/${accountIdFor(DESTEK)}`, headers: mut(devB.auth) });
      expect(last.json().ended).toBe(true);
    });
  });

  describe('hesaplar arası yalıtım', () => {
    it('ayarlar, taslaklar, arama, ekler ve görseller hesaba göre ayrılır', async () => {
      const a = await twoAccounts();
      const [x, y] = [accountIdFor(INFO), accountIdFor(DESTEK)];

      // ayarlar
      const put = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: mut(a, x),
        payload: { displayName: 'Bilgi Ekibi', signatureHtml: '<p>İmza A</p>', quickReplies: [], notifications: { desktop: false }, accountColor: 5 },
      });
      expect(put.json()).toMatchObject({ displayName: 'Bilgi Ekibi', accountColor: 5 });
      const other = await app.inject({ method: 'GET', url: '/api/settings', headers: get(a, y) });
      expect(other.json().displayName).toBe('');
      expect(other.json().signatureHtml).toBe('');
      // varsayılan renk hesap kimliğinden türer ve 0..7 aralığındadır
      expect(other.json().accountColor).toBeGreaterThanOrEqual(0);
      expect(other.json().accountColor).toBeLessThan(8);

      // taslak
      const draft = await app.inject({
        method: 'POST',
        url: '/api/drafts',
        headers: mut(a, x),
        payload: { to: [], subject: 'Yalnız A taslağı', html: '<p>a</p>', text: 'a', attachmentIds: [] },
      });
      expect(draft.statusCode, draft.body).toBe(200);
      const draftsA = await app.inject({ method: 'GET', url: '/api/conversations?folder=drafts', headers: get(a, x) });
      const draftsB = await app.inject({ method: 'GET', url: '/api/conversations?folder=drafts', headers: get(a, y) });
      expect(JSON.stringify(draftsA.json())).toContain('Yalnız A taslağı');
      expect(JSON.stringify(draftsB.json())).not.toContain('Yalnız A taslağı');

      // arama + ileti erişimi
      const list = await app.inject({ method: 'GET', url: '/api/conversations?folder=inbox&limit=100', headers: get(a, x) });
      const withAtt = (list.json().items as { latest: { id: string; hasAttachments: boolean } }[]).find((c) => c.latest.hasAttachments)!;
      const msgId = encodeURIComponent(withAtt.latest.id);
      const subject = (list.json().items as { subject: string }[])[0]!.subject;
      const foundA = await app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent(subject)}`, headers: get(a, x) });
      expect(foundA.json().items.length).toBeGreaterThan(0);
      const crossMessage = await app.inject({ method: 'GET', url: `/api/messages/${msgId}`, headers: get(a, y) });
      expect(crossMessage.statusCode).toBe(404);

      // ekler (başlıksız adreslerde `hesap` sorgusu)
      const detail = await app.inject({ method: 'GET', url: `/api/messages/${msgId}`, headers: get(a, x) });
      const att = (detail.json().attachments as { id: string; inline: boolean }[]).find((z) => !z.inline)!;
      const base = `/api/messages/${msgId}/attachments/${att.id}/download`;
      expect((await app.inject({ method: 'GET', url: `${base}?hesap=${x}`, headers: { cookie: a.cookie } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: `${base}?hesap=${y}`, headers: { cookie: a.cookie } })).statusCode).toBe(404);

      // görsel vekili
      stores.media.put('belirteç1', { owner: `${a.sid}:${x}`, messageId: 'm', mimeType: 'image/png', content: new Uint8Array([1]), expiresAt: 0 }, 60_000);
      expect((await app.inject({ method: 'GET', url: `/api/media/belirte%C3%A71?hesap=${x}`, headers: { cookie: a.cookie } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: `/api/media/belirte%C3%A71?hesap=${y}`, headers: { cookie: a.cookie } })).statusCode).toBe(404);
    });

    it('yükleme oturuma bağlıdır: gönderen değişince yeniden yüklemek gerekmez, başka oturum kullanamaz', async () => {
      const a = await twoAccounts();
      const [x, y] = [accountIdFor(INFO), accountIdFor(DESTEK)];
      const boundary = 'xx';
      const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nmerhaba\r\n--${boundary}--\r\n`;
      const up = await app.inject({
        method: 'POST',
        url: '/api/uploads',
        headers: { ...mut(a, x), 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: body,
      });
      expect(up.statusCode, up.body).toBe(200);
      const id = up.json().id as string;
      const draft = (acct: string, auth: Auth) =>
        app.inject({
          method: 'POST',
          url: '/api/drafts',
          headers: mut(auth, acct),
          payload: { to: [], subject: 'ek', html: '<p>.</p>', text: '.', attachmentIds: [id] },
        });
      expect((await draft(y, a)).statusCode).toBe(200);
      const stranger = await login(INFO);
      expect((await draft(x, stranger)).statusCode).toBe(400);
    });

    it('gönderim iptali aynı oturum ve hesap ister', async () => {
      const [x, y] = [accountIdFor(INFO), accountIdFor(DESTEK)];
      const slow = await buildApp({
        config: { ...testConfig, sendUndoMs: 5_000 },
        provider: new FakeMailProvider({ newMailIntervalMs: 0 }),
        stores: createMemoryStores(),
      });
      try {
        const s1 = authFrom(await slow.inject({ method: 'POST', url: '/api/auth/login', headers: CSRF, payload: { email: INFO, password: 'demo1234' } }));
        const added = await slow.inject({ method: 'POST', url: '/api/accounts', headers: mut(s1), payload: { email: DESTEK, password: 'demo1234' } });
        const s = authFrom(added);
        const send = await slow.inject({
          method: 'POST',
          url: '/api/send',
          headers: mut(s, x),
          payload: { mode: 'new', to: [{ name: '', email: 'ali@example.com' }], subject: 'Merhaba', html: '<p>Selam</p>', text: 'Selam', attachmentIds: [] },
        });
        expect(send.statusCode, send.body).toBe(200);
        const id = send.json().id as string;
        const wrongAccount = await slow.inject({ method: 'POST', url: `/api/sends/${id}/cancel`, headers: mut(s, y), payload: {} });
        expect(wrongAccount.statusCode).toBe(404);
        const otherSession = authFrom(await slow.inject({ method: 'POST', url: '/api/auth/login', headers: CSRF, payload: { email: INFO, password: 'demo1234' } }));
        const wrongSession = await slow.inject({ method: 'POST', url: `/api/sends/${id}/cancel`, headers: mut(otherSession, x), payload: {} });
        expect(wrongSession.statusCode).toBe(404);
        const ok = await slow.inject({ method: 'POST', url: `/api/sends/${id}/cancel`, headers: mut(s, x), payload: {} });
        expect(ok.statusCode).toBe(200);
      } finally {
        await slow.close();
      }
    });
  });

  describe('olay akışı (SSE)', () => {
    it('olaylar hesap kimliği taşır ve çıkarılan hesabın olayı hemen kesilir', async () => {
      const fast = await buildApp({
        config: testConfig,
        provider: new FakeMailProvider({ newMailIntervalMs: 25 }),
        stores: createMemoryStores(),
      });
      const address = await fast.listen({ port: 0, host: '127.0.0.1' });
      const port = Number(new URL(address).port);
      const post = (path: string, headers: Record<string, string>, payload: unknown) =>
        fast.inject({ method: 'POST', url: path, headers, payload: payload as object });
      const s1 = authFrom(await post('/api/auth/login', CSRF, { email: INFO, password: 'demo1234' }));
      const s = authFrom(await post('/api/accounts', mut(s1), { email: DESTEK, password: 'demo1234' }));
      const [x, y] = [accountIdFor(INFO), accountIdFor(DESTEK)];

      const seen: { hesap: string; event: string; at: number }[] = [];
      const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers: { cookie: s.cookie } }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buf += chunk;
          for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (ev && data) seen.push({ event: ev, hesap: (JSON.parse(data) as { hesap: string }).hesap, at: Date.now() });
          }
        });
      });
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      try {
        await wait(300);
        expect(new Set(seen.filter((e) => e.event === 'new-mail').map((e) => e.hesap))).toEqual(new Set([x, y]));
        expect(seen.every((e) => typeof e.hesap === 'string' && e.hesap.length === 16)).toBe(true);

        await fast.inject({ method: 'DELETE', url: `/api/accounts/${y}`, headers: mut(s) });
        const cut = Date.now();
        await wait(300);
        expect(seen.filter((e) => e.hesap === y && e.at > cut)).toEqual([]);
        expect(seen.filter((e) => e.hesap === x && e.at > cut).length).toBeGreaterThan(0);
      } finally {
        req.destroy();
        await fast.close();
      }
    });

    it('hesap eklenince eski akış kapanır (istemci yeniden bağlanır)', async () => {
      const srv = await buildApp({ config: testConfig, provider: new FakeMailProvider({ newMailIntervalMs: 0 }), stores: createMemoryStores() });
      const address = await srv.listen({ port: 0, host: '127.0.0.1' });
      const port = Number(new URL(address).port);
      const s1 = authFrom(await srv.inject({ method: 'POST', url: '/api/auth/login', headers: CSRF, payload: { email: INFO, password: 'demo1234' } }));
      let ended = false;
      const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers: { cookie: s1.cookie } }, (res) => {
        res.resume();
        res.on('end', () => {
          ended = true;
        });
      });
      try {
        await new Promise((r) => setTimeout(r, 150));
        await srv.inject({ method: 'POST', url: '/api/accounts', headers: mut(s1), payload: { email: DESTEK, password: 'demo1234' } });
        await new Promise((r) => setTimeout(r, 150));
        expect(ended).toBe(true);
      } finally {
        req.destroy();
        await srv.close();
      }
    });
  });

  describe('bağlantı anahtarı', () => {
    it('şifre, sunucu ya da kullanıcı adı farklıysa anahtar farklıdır', () => {
      const base = { email: 'A@Ornek.com', password: 'bir' };
      expect(connectionKey(base)).toBe(connectionKey({ ...base, email: 'a@ornek.com' }));
      expect(connectionKey(base)).not.toBe(connectionKey({ ...base, password: 'iki' }));
      const server = { imap: { host: 'imap.x.com', port: 993, secure: true }, smtp: { host: 'smtp.x.com', port: 465, secure: true } };
      expect(connectionKey(base)).not.toBe(connectionKey({ ...base, server }));
      expect(connectionKey({ ...base, server })).not.toBe(connectionKey({ ...base, server: { ...server, username: 'kullanici' } }));
      expect(connectionKey(base)).not.toContain('bir');
    });
  });
});
