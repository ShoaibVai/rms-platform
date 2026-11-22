import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.service.js';
import { REDIS, REDIS_PUBLISHER, REDIS_SUBSCRIBER } from '../config/tokens.js';

function createRedis(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

@Injectable()
class RedisLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(REDIS_PUBLISHER) private readonly publisher: Redis,
    @Inject(REDIS_SUBSCRIBER) private readonly subscriber: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([this.redis.quit(), this.publisher.quit(), this.subscriber.quit()]);
  }
}

/**
 * Redis clients: `REDIS` for application state (idempotency, rate limits, session
 * FSM, carts), and a dedicated pub/sub pair for the Socket.IO adapter (ADR-002).
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [AppConfig],
      useFactory: (config: AppConfig) => createRedis(config.env.REDIS_URL),
    },
    {
      provide: REDIS_PUBLISHER,
      inject: [AppConfig],
      useFactory: (config: AppConfig) => createRedis(config.env.REDIS_URL),
    },
    {
      provide: REDIS_SUBSCRIBER,
      inject: [REDIS_PUBLISHER],
      useFactory: (publisher: Redis) => publisher.duplicate(),
    },
    RedisLifecycle,
  ],
  exports: [REDIS, REDIS_PUBLISHER, REDIS_SUBSCRIBER],
})
export class RedisModule {}
