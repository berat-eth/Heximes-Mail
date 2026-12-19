import Redis from 'ioredis';
import type { AppConfig } from '../config';
import { parseCredKey } from '../lib/crypto';
import { createMemoryStores } from './memory';
import { createRedisStores } from './redis';
import type { Stores } from './types';

export * from './types';

export async function createStores(config: AppConfig): Promise<Stores> {
  if (config.redisUrl) {
    const redis = new Redis(config.redisUrl, {
      maxRetriesPerRequest: 2,
      connectTimeout: 4000,
      enableReadyCheck: true,
      lazyConnect: false,
    });
    // Bağlantı hataları süreç çökertmesin; komutlar hata döndürür.
    redis.on('error', () => {});
    try {
      await redis.ping();
    } catch {
      redis.disconnect();
      throw new Error(
        'Redis’e bağlanılamadı. REDIS_URL değerini ve sunucunun çalıştığını kontrol edin.',
      );
    }
    return createRedisStores(redis, parseCredKey(config.credKey));
  }
  return createMemoryStores({ credKey: config.credKey ? parseCredKey(config.credKey) : undefined });
}
