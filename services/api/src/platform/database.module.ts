import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { createDatabase } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import { DATABASE } from '../config/tokens.js';

/**
 * The API owns exactly one database client: Drizzle over `rms_app` with RLS via
 * `withTenant` (ADR-004, ADR-011). The Prisma provider was removed with the last
 * ported module.
 */
@Injectable()
class DrizzleLifecycle implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: DatabaseClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.$client.end();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      useFactory: () => createDatabase({ applicationName: 'rms-api' }),
    },
    DrizzleLifecycle,
  ],
  exports: [DATABASE],
})
export class DatabaseModule {}
