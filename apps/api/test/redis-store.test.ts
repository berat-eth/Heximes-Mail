import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionRecord } from '@heximes/shared';
import { buildApp } from '../src/app';
import { accountIdFor } from '../src/lib/account';
import { sha256Hex } from '../src/lib/crypto';
import { createRedisStores } from '../src/stores/redis';
import { FakeMailProvider } from './support/fake-mail/provider';
import { testConfig } from './support/config';

const hasRedis = spawnSync('redis-server', ['--version'], { stdio: 'ignore' }).status === 0;

/** Özel örnek: geçici dizinde unix soketi üzerinde açılır; yalnız kendi PID'si ile kapatılır. */
describe.skipIf(!hasRedis)('Redis oturum deposu (özel örnek)', () => {
  let dir = '';
  let proc: ChildProcess | null = null;
  let redis: Redis;
  const key = Buffer.alloc(32, 7);

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'hp-redis-'));
    const sock = path.join(dir, 'r.sock');
    proc = spawn('redis-server', ['--port', '0', '--unixsocket', sock, '--save', '', '--appendonly', 'no', '--dir', dir], {
      stdio: 'ignore',
    });
    for (let i = 0; i < 100 && !existsSync(sock); i += 1) await new Promise((r) => setTimeout(r, 50));
    redis = new Redis({ path: sock, maxRetriesPerRequest: 2 });
    await redis.ping();
  }, 20_000);

  afterAll(async () => {
    redis?.disconnect();
    if (proc?.pid) process.kill(proc.pid, 'SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const rec = (id: string, emails: string[]): SessionRecord => ({
    id,
    accounts: emails.map((email) => ({ id: accountIdFor(email), email, mustChangePassword: false })),
    csrfToken: 'c',
    createdAt: 1,
    lastSeen: 1,
    userAgent: '',
  });

  it('eşzamanlı hesap ekleme/çıkarma hesap kaybettirmez', async () => {
    const { sessions } = createRedisStores(redis, key);
    await sessions.create(rec('s1', ['a@x.com']), 60_000);
    const emails = Array.from({ length: 20 }, (_, i) => `k${i}@x.com`);
    await Promise.all(
      emails.map((email) =>
        sessions.mutate('s1', (r) => {
          r.accounts.push({ id: accountIdFor(email), email, mustChangePassword: false });
          return r;
        }),
      ),
    );
    const after = await sessions.get('s1');
    expect(after?.accounts).toHaveLength(21);
    // Aynı anda yarısı çıkarılır, yarısı güncellenir.
    await Promise.all(
      emails.map((email, i) =>
        sessions.mutate('s1', (r) => {
          if (i % 2 === 0) r.accounts = r.accounts.filter((a) => a.email !== email);
          else r.accounts.find((a) => a.email === email)!.mustChangePassword = true;
          return r;
        }),
      ),
    );
    const final = await sessions.get('s1');
    expect(final?.accounts).toHaveLength(11);
    expect(final?.accounts.filter((a) => a.mustChangePassword)).toHaveLength(10);
    expect((await sessions.listByAccount(accountIdFor('k1@x.com'))).map((s) => s.id)).toEqual(['s1']);
    expect(await sessions.listByAccount(accountIdFor('k0@x.com'))).toEqual([]);
  });

  it('boşalan oturum silinir; dizinden de düşer', async () => {
    const { sessions } = createRedisStores(redis, key);
    await sessions.create(rec('s2', ['solo@x.com']), 60_000);
    expect(await sessions.mutate('s2', () => null)).toBeNull();
    expect(await sessions.get('s2')).toBeNull();
    expect(await sessions.listByAccount(accountIdFor('solo@x.com'))).toEqual([]);
  });

  it('sırlar oturum kimliğiyle ayrılır; ad alanı v2, ayarlar v1 kalır', async () => {
    const stores = createRedisStores(redis, key);
    await stores.credentials.set('sA', 'u@x.com', { password: 'p1' }, 60_000);
    expect(await stores.credentials.get('sA', 'U@X.com')).toEqual({ password: 'p1' });
    expect(await stores.credentials.get('sB', 'u@x.com')).toBeNull();
    const raw = await redis.get(`hp:v2:cred:${sha256Hex('sA|u@x.com').slice(0, 32)}`);
    expect(raw).toBeTruthy();
    expect(raw).not.toContain('p1');
    await stores.settings.set('u@x.com', { displayName: 'Ad', signatureHtml: '', quickReplies: [], notifications: { desktop: false }, accountColor: 2 });
    const keys = await redis.keys('hp:*');
    expect(keys.some((k) => k.startsWith('hp:v1:settings:'))).toBe(true);
    expect(keys.some((k) => k.startsWith('hp:v2:cred:'))).toBe(true);
    expect(keys.filter((k) => k.startsWith('hp:v1:sess') || k.startsWith('hp:v1:cred'))).toEqual([]);
  });

  it('istek oturumun ve her hesap sırrının süresini uzatır', async () => {
    const stores = createRedisStores(redis, key);
    const app = await buildApp({
      config: { ...testConfig, sessionTtlMs: 60 * 60 * 1000 },
      provider: new FakeMailProvider({ newMailIntervalMs: 0 }),
      stores: { ...stores, close: async () => undefined },
    });
    try {
      const csrf = { 'x-requested-with': 'heximes-posta' };
      const first = await app.inject({ method: 'POST', url: '/api/auth/login', headers: csrf, payload: { email: 'info@yesilvadi.com', password: 'demo1234' } });
      let cookie = String(first.headers['set-cookie']).split(';')[0]!;
      const added = await app.inject({
        method: 'POST',
        url: '/api/accounts',
        headers: { cookie, ...csrf, 'x-csrf-token': first.json().csrfToken },
        payload: { email: 'destek@yesilvadi.com', password: 'demo1234' },
      });
      expect(added.statusCode, added.body).toBe(200);
      cookie = String(added.headers['set-cookie']).split(';')[0]!;
      const sid = sha256Hex(cookie.split('=')[1]!);
      const sessKey = `hp:v2:sess:${sid}`;
      const credKeys = ['info@yesilvadi.com', 'destek@yesilvadi.com'].map((e) => `hp:v2:cred:${sha256Hex(`${sid}|${e}`).slice(0, 32)}`);
      // Süreleri kısaltıp lastSeen'i eskit: sonraki istek hepsini yeniden uzatmalı.
      await stores.sessions.mutate(sid, (r) => ({ ...r, lastSeen: 0 }));
      for (const k of [sessKey, ...credKeys]) await redis.pexpire(k, 5_000);
      const res = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } });
      expect(res.statusCode).toBe(200);
      for (const k of [sessKey, ...credKeys]) expect(await redis.pttl(k), k).toBeGreaterThan(3_000_000);
      expect(res.json().accounts).toHaveLength(2);
    } finally {
      await app.close();
    }
  });
});
