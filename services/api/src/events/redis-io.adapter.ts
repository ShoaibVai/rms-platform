import { IoAdapter } from '@nestjs/platform-socket.io';
import type { INestApplicationContext } from '@nestjs/common';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import type { ServerOptions } from 'socket.io';

/**
 * Socket.IO Redis adapter (ADR-002): any api replica can emit to any connected
 * client, and offline replay keeps working across restarts.
 */
export class RedisIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions): unknown {
    const server = super.createIOServer(port, {
      ...options,
      path: '/socket.io',
      cors: { origin: true, credentials: false },
      transports: ['websocket', 'polling'],
    });
    server.adapter(createAdapter(this.publisher, this.subscriber));
    return server;
  }
}
