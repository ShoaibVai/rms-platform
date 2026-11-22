import { Redis } from 'ioredis';

/** BullMQ-compatible options: blocking stream reads need unlimited retries. */
export function createRedis(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });
}
