import { createClient, type RedisClientType } from 'redis';
import type { AppLogger } from './logger.js';

export type KairoRedisClient = RedisClientType;

export interface RedisStore {
  client: KairoRedisClient;
  prefix: string;
  isReady(): boolean;
  ping(timeoutMs?: number): Promise<boolean>;
  close(): Promise<void>;
  key(...parts: string[]): string;
}

export async function connectRedis(
  url: string,
  prefix: string,
  logger: AppLogger,
): Promise<RedisStore> {
  const client: KairoRedisClient = createClient({
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (retries) => Math.min(retries * 200, 3000),
    },
  });

  client.on('error', (err) => {
    logger.warn({ errorType: typeof err }, 'Redis client error');
  });

  await client.connect();
  logger.info('Connected to Redis');

  return {
    client,
    prefix,
    isReady() {
      return client.isReady;
    },
    async ping(timeoutMs = 2000) {
      if (!client.isReady) return false;
      try {
        const pingPromise = client.ping();
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Redis ping timeout')), timeoutMs),
        );
        const result = await Promise.race([pingPromise, timeoutPromise]);
        return result === 'PONG';
      } catch {
        return false;
      }
    },
    async close() {
      if (client.isOpen) {
        await client.quit().catch(() => client.disconnect());
        logger.info('Disconnected from Redis');
      }
    },
    key(...parts: string[]) {
      return [prefix, ...parts].join(':');
    },
  };
}
