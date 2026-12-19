import type { AppConfig } from '../../src/config';

export const testConfig: AppConfig = {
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
