import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '@rms/db';
import { createDatabase } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import { DATABASE, PRISMA } from '../config/tokens.js';

/**
 * Two clients during the ADR-011 cutover: Prisma for the modules that are still
 * being ported, Drizzle (`rms_app`, RLS via `withTenant`) for the ported ones.
 * The Prisma provider disappears when the last module lands.
 */
@Injectable()
class PrismaLifecycle implements OnApplicationShutdown {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.prisma.$disconnect();
  }
}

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
    { provide: PRISMA, useFactory: createPrismaClient },
    {
      provide: DATABASE,
      useFactory: () => createDatabase({ applicationName: 'rms-api' }),
    },
    PrismaLifecycle,
    DrizzleLifecycle,
  ],
  exports: [PRISMA, DATABASE],
})
export class DatabaseModule {}
