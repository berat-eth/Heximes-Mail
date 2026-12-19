import { describe, expect, it, vi } from 'vitest';
import type { MailProvider, SendInput } from '@heximes/shared';
import { loadConfig } from '../src/config';
import { trustedTarget } from '../src/lib/server-guard';
import { Outbox } from '../src/mail/outbox';

const env = { NODE_ENV: 'production', IMAP_HOST: 'mail.ornek.com', SMTP_HOST: 'mail.ornek.com', TRUST_PROXY: '1' };

describe('üretim güvenliği', () => {
  it('üretimde kullanıcı tanımlı sunucu ile açılmaz', () => {
    expect(() => loadConfig({ ...env, ALLOW_CUSTOM_SERVERS: '1' })).toThrow(/ALLOW_CUSTOM_SERVERS/);
    expect(loadConfig(env)).toMatchObject({ allowCustomServers: false, trustProxy: 'loopback' });
  });
  it('587 portunda STARTTLS zorunludur', () => {
    expect(trustedTarget({ host: 'x', port: 587, secure: false }).requireTLS).toBe(true);
  });
  it('kapanışta bekleyen posta kaybolmaz, bir kez gönderilir', async () => {
    const send = vi.fn(async () => ({ messageId: 'x' }));
    const box = new Outbox({ send } as unknown as MailProvider, () => {});
    box.enqueue({ email: 'a@b.com', password: 'x' }, { mode: 'new' } as SendInput, [], 60_000, { sessionId: 's', accountId: 'a' });
    await box.close();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
