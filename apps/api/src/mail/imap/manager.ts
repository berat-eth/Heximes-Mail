import { ImapFlow, type MailboxLockObject } from 'imapflow';
import type { AccountCredentials, ConnectionState, MailEvent, ServerEndpoint, WatchHandle } from '@heximes/shared';
import { MailError } from '../../lib/errors';
import { resolveCustomEndpoint, trustedTarget, type ConnectTarget } from '../../lib/server-guard';

export const INBOX = 'INBOX';

export interface ImapConnectionManagerOptions {
  host: string;
  port: number;
  secure: boolean;
  autoIdleDelayMs?: number;
  idleCloseMs?: number;
  onState?: (email: string, state: ConnectionState) => void;
}

interface AccountConn {
  email: string;
  password: string;
  /** Kullanıcının girdiği IMAP sunucusu; yoksa yapılandırmadaki varsayılan. */
  server: ServerEndpoint | null;
  username: string;
  watchers: Set<(event: MailEvent) => void>;
  client: ImapFlow | null;
  connecting: Promise<ImapFlow> | null;
  state: ConnectionState;
  backoffMs: number;
  reconnectTimer: NodeJS.Timeout | null;
  closeTimer: NodeJS.Timeout | null;
  destroying: boolean;
}

function endpointKey(ep: ServerEndpoint | null): string {
  return ep ? `${ep.host.toLowerCase()}:${ep.port}:${ep.secure ? 1 : 0}` : '';
}

export function translateImapError(err: unknown): MailError {
  if (err instanceof MailError) return err;
  const code = (err as { code?: string } | null)?.code ?? '';
  if (/auth/i.test(code)) return new MailError('AUTH', 'Posta sunucusuna giriş yapılamadı.', 502);
  if (/no.?connection|closed|timeout|econn|etimedout/i.test(code)) {
    return new MailError('NO_CONNECTION', 'Posta sunucusuna ulaşılamıyor. Bağlantınızı kontrol edip tekrar deneyin.', 502);
  }
  return new MailError('IMAP_ERROR', 'Posta sunucusuyla işlem tamamlanamadı. Lütfen tekrar deneyin.', 502);
}

/**
 * Kullanıcı (hesap) başına tek paylaşılan IMAP bağlantısı yönetir.
 * - Oturumlar aynı bağlantıyı paylaşır; kimlik bilgisi yalnız sunucu tarafında kalır.
 * - Boşta kalınca (izleyici yokken) bağlantı kapatılır.
 * - Beklenmedik kopmada artan bekleme (1s → 2s → … → 60s) ile yeniden bağlanılır.
 * - ImapFlow'un otomatik IDLE desteğiyle INBOX izlenir; yeni posta SSE'ye iletilir.
 */
export class ImapConnectionManager {
  private readonly accounts = new Map<string, AccountConn>();

  constructor(private readonly opts: ImapConnectionManagerOptions) {}

  private conn(account: AccountCredentials): AccountConn {
    const email = account.email.trim().toLowerCase();
    let existing = this.accounts.get(email);
    if (!existing) {
      existing = {
        email,
        password: account.password,
        server: account.server?.imap ?? null,
        username: account.server?.username || email,
        watchers: new Set(),
        client: null,
        connecting: null,
        state: 'offline',
        backoffMs: 1000,
        reconnectTimer: null,
        closeTimer: null,
        destroying: false,
      };
      this.accounts.set(email, existing);
    } else {
      existing.password = account.password;
      const nextServer = account.server?.imap ?? null;
      const nextUser = account.server?.username || email;
      if (endpointKey(existing.server) !== endpointKey(nextServer) || existing.username !== nextUser) {
        // Aynı hesap başka sunucuyla yeniden giriş yaptı: eski bağlantı bırakılır.
        existing.server = nextServer;
        existing.username = nextUser;
        const old = existing.client;
        existing.client = null;
        try {
          old?.close();
        } catch {
          // yoksay
        }
      }
    }
    return existing;
  }

  private notifyState(conn: AccountConn, state: ConnectionState): void {
    if (conn.state === state) return;
    conn.state = state;
    this.opts.onState?.(conn.email, state);
    // Bağlantı durumu, açık SSE izleyicilerine `connection` olayı olarak iletilir.
    this.emit(conn, { type: 'connection', state });
  }

  private emit(conn: AccountConn, event: MailEvent): void {
    for (const listener of conn.watchers) {
      try {
        listener(event);
      } catch {
        // dinleyici hatası diğerlerini etkilemesin
      }
    }
  }

  private async target(conn: AccountConn): Promise<ConnectTarget> {
    if (conn.server) return resolveCustomEndpoint(conn.server, 'imap');
    if (!this.opts.host) {
      throw new MailError('NO_SERVER', 'Posta sunucusu tanımlı değil. Lütfen yeniden giriş yapıp sunucu ayarlarını girin.', 400);
    }
    return trustedTarget({ host: this.opts.host, port: this.opts.port, secure: this.opts.secure });
  }

  private createClient(conn: AccountConn, target: ConnectTarget): ImapFlow {
    return new ImapFlow({
      host: target.host,
      port: target.port,
      secure: target.secure,
      ...(target.servername ? { servername: target.servername } : {}),
      ...(target.requireTLS ? { doSTARTTLS: true } : {}),
      auth: { user: conn.username, pass: conn.password },
      logger: false,
      disableAutoIdle: false,
      autoIdleDelay: this.opts.autoIdleDelayMs ?? 1500,
      maxIdleTime: 4 * 60 * 1000,
      greetingTimeout: 15000,
      connectionTimeout: 15000,
      socketTimeout: 5 * 60 * 1000,
    });
  }

  private async ensureClient(conn: AccountConn): Promise<ImapFlow> {
    if (conn.client && !conn.destroying) return conn.client;
    if (conn.connecting) return conn.connecting;

    conn.connecting = (async () => {
      let client: ImapFlow;
      try {
        client = this.createClient(conn, await this.target(conn));
      } catch (err) {
        conn.connecting = null;
        throw translateImapError(err);
      }
      try {
        // 'error' dinleyicisi olmadan süreç çökebilir; içeriği günlüğe yazılmaz.
        client.on('error', () => {});
        client.on('close', () => this.handleClosed(conn, client));
        client.on('exists', (data) => {
          if (data.path === INBOX && data.count > data.prevCount) {
            this.emit(conn, { type: 'new-mail', folderId: 'inbox' });
          }
        });
        await client.connect();
        conn.client = client;
        conn.backoffMs = 1000;
        this.notifyState(conn, 'connected');
        return client;
      } catch (err) {
        if (conn.client === client) conn.client = null;
        try {
          client.close();
        } catch {
          // yoksay
        }
        throw translateImapError(err);
      } finally {
        conn.connecting = null;
      }
    })();
    return conn.connecting;
  }

  private handleClosed(conn: AccountConn, client: ImapFlow): void {
    if (conn.client !== client) return;
    conn.client = null;
    if (conn.destroying) return;
    if (conn.watchers.size > 0) {
      this.notifyState(conn, 'reconnecting');
      this.scheduleReconnect(conn);
    } else {
      this.notifyState(conn, 'offline');
    }
  }

  private scheduleReconnect(conn: AccountConn): void {
    if (conn.reconnectTimer || conn.destroying) return;
    const delay = conn.backoffMs + Math.floor(Math.random() * 250);
    conn.backoffMs = Math.min(conn.backoffMs * 2, 60_000);
    conn.reconnectTimer = setTimeout(() => {
      conn.reconnectTimer = null;
      if (conn.destroying || conn.watchers.size === 0) return;
      void this.connectForWatch(conn);
    }, delay);
    conn.reconnectTimer.unref?.();
  }

  private async connectForWatch(conn: AccountConn): Promise<void> {
    try {
      const client = await this.ensureClient(conn);
      await client.mailboxOpen(INBOX, { readOnly: true }).catch(() => {});
      if (conn.watchers.size > 0) this.notifyState(conn, 'connected');
    } catch {
      if (conn.watchers.size > 0) {
        this.notifyState(conn, 'reconnecting');
        this.scheduleReconnect(conn);
      }
    }
  }

  private clearCloseTimer(conn: AccountConn): void {
    if (conn.closeTimer) {
      clearTimeout(conn.closeTimer);
      conn.closeTimer = null;
    }
  }

  private armCloseTimer(conn: AccountConn): void {
    if (conn.watchers.size > 0 || conn.closeTimer || conn.destroying) return;
    conn.closeTimer = setTimeout(() => {
      conn.closeTimer = null;
      void this.closeIdle(conn);
    }, this.opts.idleCloseMs ?? 5 * 60 * 1000);
    conn.closeTimer.unref?.();
  }

  private async closeIdle(conn: AccountConn): Promise<void> {
    if (conn.watchers.size > 0) return;
    const client = conn.client;
    conn.client = null;
    conn.destroying = true;
    try {
      await client?.logout();
    } catch {
      try {
        client?.close();
      } catch {
        // yoksay
      }
    }
    conn.destroying = false;
    this.notifyState(conn, 'offline');
    if (!conn.client && conn.watchers.size === 0 && !conn.connecting) {
      this.accounts.delete(conn.email);
    }
  }

  private restoreInboxSoon(conn: AccountConn, client: ImapFlow): void {
    const timer = setTimeout(() => {
      if (conn.destroying || conn.client !== client) return;
      if (client.mailbox && client.mailbox.path === INBOX) return;
      void (async () => {
        try {
          const lock: MailboxLockObject = await client.getMailboxLock(INBOX, { readOnly: true });
          lock.release();
        } catch {
          // bağlantı koptuysa 'close' olayı yeniden bağlanmayı üstlenir
        }
      })();
    }, 60);
    timer.unref?.();
  }

  /** Kilitsiz komutlar (list, status, create, append) için ortak bağlantı. */
  async withClient<T>(account: AccountCredentials, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const conn = this.conn(account);
    this.clearCloseTimer(conn);
    try {
      const client = await this.ensureClient(conn);
      return await fn(client);
    } catch (err) {
      throw translateImapError(err);
    } finally {
      if (conn.watchers.size === 0) this.armCloseTimer(conn);
    }
  }

  /** Belirli bir posta kutusunu kilitleyip işlem yapar; sonra INBOX izlemesini geri kurar. */
  async withMailbox<T>(
    account: AccountCredentials,
    path: string,
    readOnly: boolean,
    fn: (client: ImapFlow) => Promise<T>,
  ): Promise<T> {
    const conn = this.conn(account);
    this.clearCloseTimer(conn);
    let lock: MailboxLockObject | null = null;
    let client: ImapFlow | null = null;
    try {
      client = await this.ensureClient(conn);
      lock = await client.getMailboxLock(path, { readOnly });
      return await fn(client);
    } catch (err) {
      throw translateImapError(err);
    } finally {
      try {
        lock?.release();
      } catch {
        // yoksay
      }
      if (client && conn.watchers.size > 0) this.restoreInboxSoon(conn, client);
      if (conn.watchers.size === 0) this.armCloseTimer(conn);
    }
  }

  async watch(account: AccountCredentials, listener: (event: MailEvent) => void): Promise<WatchHandle> {
    const conn = this.conn(account);
    conn.watchers.add(listener);
    this.clearCloseTimer(conn);
    if (conn.client && !conn.destroying) {
      // Bağlantı posta listesi için zaten açılmış olabilir: yeni dinleyiciye güncel durumu hemen bildir
      // (notifyState aynı durumu tekrar yaymaz) ve INBOX'ın IDLE ile izlendiğinden emin ol.
      conn.state = 'connected';
      try {
        listener({ type: 'connection', state: 'connected' });
      } catch {
        // yoksay
      }
      this.restoreInboxSoon(conn, conn.client);
    } else if (!conn.connecting) {
      void this.connectForWatch(conn);
    } else {
      // Bağlantı başka bir istek için kuruluyor: bitince bu dinleyiciye de bildir.
      void conn.connecting.then(
        (client) => {
          if (!conn.watchers.has(listener)) return;
          conn.state = 'connected';
          try {
            listener({ type: 'connection', state: 'connected' });
          } catch {
            // yoksay
          }
          this.restoreInboxSoon(conn, client);
        },
        () => {
          if (conn.watchers.has(listener)) void this.connectForWatch(conn);
        },
      );
    }
    let closed = false;
    return {
      close: () => {
        if (closed) return;
        closed = true;
        conn.watchers.delete(listener);
        if (conn.watchers.size === 0) {
          if (conn.reconnectTimer) {
            clearTimeout(conn.reconnectTimer);
            conn.reconnectTimer = null;
          }
          this.armCloseTimer(conn);
        }
      },
    };
  }

  async close(): Promise<void> {
    const all = [...this.accounts.values()];
    this.accounts.clear();
    await Promise.all(
      all.map(async (conn) => {
        conn.destroying = true;
        if (conn.reconnectTimer) clearTimeout(conn.reconnectTimer);
        if (conn.closeTimer) clearTimeout(conn.closeTimer);
        conn.watchers.clear();
        const client = conn.client;
        conn.client = null;
        try {
          await client?.logout();
        } catch {
          try {
            client?.close();
          } catch {
            // yoksay
          }
        }
      }),
    );
  }
}
