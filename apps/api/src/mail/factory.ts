import type { MailProvider } from '@heximes/shared';
import type { AppConfig } from '../config';
import { ImapMailProvider } from './imap/provider';

export function createMailProvider(config: AppConfig): MailProvider {
  return new ImapMailProvider({ imap: config.imap, smtp: config.smtp });
}
