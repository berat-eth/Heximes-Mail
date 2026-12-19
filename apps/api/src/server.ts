import { buildApp } from './app';
import { loadConfig } from './config';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger =
    config.logLevel === 'silent'
      ? false
      : {
          level: config.logLevel,
          // İstek gövdeleri, konu ve adresler günlüğe yazılmaz.
          redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
        };
  const app = await buildApp({ config, logger });
  const close = async (signal: string) => {
    app.log.info({ event: 'shutdown', signal }, 'Sunucu kapatılıyor');
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGINT', () => void close('SIGINT'));
  process.once('SIGTERM', () => void close('SIGTERM'));
  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    { event: 'listening', host: config.host, port: config.port, web: config.serveWeb },
    'Heximes Mail API hazır',
  );
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Sunucu başlatılamadı.';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
