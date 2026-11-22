import type { Redis } from 'ioredis';

/**
 * Consumer dedupe by event id (ADR-003): `SET NX` acts as an in-flight lock so
 * a reclaimed duplicate cannot run concurrently; on success the key keeps the
 * 48 h dedupe TTL. On failure the lock is released so the retry can run.
 */
export class Dedupe {
  constructor(
    private readonly redis: Redis,
    private readonly ttlSeconds: number,
    private readonly lockSeconds = 300,
  ) {}

  private key(consumer: string, eventId: string | number): string {
    return `rms:dedupe:${consumer}:${eventId}`;
  }

  async acquire(consumer: string, eventId: string | number): Promise<boolean> {
    const result = await this.redis.set(
      this.key(consumer, eventId),
      '1',
      'EX',
      this.lockSeconds,
      'NX',
    );
    return result === 'OK';
  }

  async complete(consumer: string, eventId: string | number): Promise<void> {
    await this.redis.set(this.key(consumer, eventId), '1', 'EX', this.ttlSeconds);
  }

  async release(consumer: string, eventId: string | number): Promise<void> {
    await this.redis.del(this.key(consumer, eventId));
  }
}
