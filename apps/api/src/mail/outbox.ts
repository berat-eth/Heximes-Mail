import type {
  AccountCredentials,
  ComposeMode,
  DraftInput,
  MailProvider,
  ResolvedAttachment,
  SendInput,
} from '@heximes/shared';
import { randomToken } from '../lib/crypto';
import { friendlyMailError } from '../lib/errors';

export interface OutboxResult {
  sendId: string;
  ok: boolean;
  error?: string;
}

/** Gönderimi başlatan oturum ve hesap: geri alma yalnız bunlara açıktır. */
export interface OutboxOwner {
  sessionId: string;
  accountId: string;
}

interface Job {
  id: string;
  owner: OutboxOwner;
  email: string;
  account: AccountCredentials;
  draft: DraftInput;
  attachments: ResolvedAttachment[];
  mode: ComposeMode;
  sendAt: number;
  timer: NodeJS.Timeout | null;
  state: 'pending' | 'sending';
}

export type CancelResult = 'cancelled' | 'not-found' | 'too-late';

/** Geri alınabilir gönderim kuyruğu: ileti, süre dolunca sağlayıcı üzerinden gönderilir. */
export class Outbox {
  private readonly jobs = new Map<string, Job>();

  constructor(
    private readonly provider: MailProvider,
    private readonly onResult: (owner: OutboxOwner, result: OutboxResult) => void,
  ) {}

  enqueue(
    account: AccountCredentials,
    message: SendInput,
    attachments: ResolvedAttachment[],
    delayMs: number,
    owner: OutboxOwner,
  ): { id: string; sendAt: number } {
    const id = randomToken(12);
    const wait = Math.max(0, delayMs);
    const { mode, ...draft } = message;
    const job: Job = {
      id,
      owner,
      email: account.email.trim().toLowerCase(),
      account,
      draft,
      attachments,
      mode,
      sendAt: Date.now() + wait,
      timer: null,
      state: 'pending',
    };
    job.timer = setTimeout(() => void this.fire(id), wait);
    job.timer.unref?.();
    this.jobs.set(id, job);
    return { id, sendAt: job.sendAt };
  }

  /** Kullanıcının kuyrukta bekleyen/gönderilmekte olan iş sayısı (bellek koruması için). */
  countFor(email: string): number {
    const key = email.trim().toLowerCase();
    let n = 0;
    for (const job of this.jobs.values()) if (job.email === key) n += 1;
    return n;
  }

  cancel(owner: OutboxOwner, id: string): CancelResult {
    const job = this.jobs.get(id);
    if (!job) return 'not-found';
    if (job.owner.sessionId !== owner.sessionId || job.owner.accountId !== owner.accountId) return 'not-found';
    if (job.state === 'sending') return 'too-late';
    if (job.timer) clearTimeout(job.timer);
    this.jobs.delete(id);
    return 'cancelled';
  }

  private async fire(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.state !== 'pending') return;
    job.state = 'sending';
    job.timer = null;
    try {
      await this.provider.send(job.account, job.draft, job.attachments, job.mode);
      this.onResult(job.owner, { sendId: id, ok: true });
    } catch (err) {
      this.onResult(job.owner, { sendId: id, ok: false, error: friendlyMailError(err) });
    } finally {
      this.jobs.delete(id);
    }
  }

  /** Kapanışta geri alma süresi beklenmez: bekleyen iletiler hemen gönderilir, kaybolmaz. */
  async close(): Promise<void> {
    for (const job of this.jobs.values()) {
      if (job.timer) clearTimeout(job.timer);
      if (job.state === 'pending') void this.fire(job.id);
    }
    const deadline = Date.now() + 40_000;
    while (this.jobs.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  }
}
