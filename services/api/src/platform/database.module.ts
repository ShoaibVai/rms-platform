import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '@rms/db';
import { PRISMA } from '../config/tokens.js';

@Injectable()
class PrismaLifecycle implements OnApplicationShutdown {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.prisma.$disconnect();
  }
}

@Global()
@Module({
  providers: [{ provide: PRISMA, useFactory: createPrismaClient }, PrismaLifecycle],
  exports: [PRISMA],
})
export class DatabaseModule {}
