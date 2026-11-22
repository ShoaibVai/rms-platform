import { Controller, Get, Inject } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { Public } from '../auth/decorators/public.decorator.js';
import { PRISMA, REDIS } from '../config/tokens.js';

interface HealthResponse {
  status: 'ok' | 'degraded';
  checks: { database: string; redis: string };
  uptime_seconds: number;
}

/** Phase 2 health probe (AGENTS §7): dependency-aware, public, no tenant scope. */
@Controller('health')
export class HealthController {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Public()
  @Get()
  async check(): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([this.checkDatabase(), this.checkRedis()]);
    return {
      status: database === 'up' && redis === 'up' ? 'ok' : 'degraded',
      checks: { database, redis },
      uptime_seconds: Math.round(process.uptime()),
    };
  }

  private async checkDatabase(): Promise<string> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return 'up';
    } catch {
      return 'down';
    }
  }

  private async checkRedis(): Promise<string> {
    try {
      const pong = await this.redis.ping();
      return pong === 'PONG' ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }
}
