import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.service.js';
import { PRISMA, REDIS } from '../config/tokens.js';
import { AppLogger } from '../platform/logger.service.js';
import { RateLimitService } from '../platform/rate-limit.service.js';
import { TenantService } from '../platform/tenant.service.js';
import { TokenService } from '../auth/token.service.js';
import { QrService } from '../qr/qr.service.js';
import { MenuService } from '../menu/menu.service.js';
import { HonoCoreModule } from './hono-core.module.js';

export interface HonoContainer {
  app: INestApplicationContext;
  config: AppConfig;
  prisma: PrismaClient;
  redis: Redis;
  logger: AppLogger;
  tokens: TokenService;
  tenant: TenantService;
  rateLimits: RateLimitService;
  qr: QrService;
  menu: MenuService;
  close: () => Promise<void>;
}

/**
 * Nest is used only as a DI container in the Hono slice. No HTTP adapter,
 * controller or Socket.IO gateway is created here.
 */
export async function createHonoContainer(): Promise<HonoContainer> {
  const app = await NestFactory.createApplicationContext(HonoCoreModule, {
    logger: false,
  });
  const config = app.get(AppConfig);
  const prisma = app.get<PrismaClient>(PRISMA);
  const redis = app.get<Redis>(REDIS);
  return {
    app,
    config,
    prisma,
    redis,
    logger: app.get(AppLogger),
    tokens: app.get(TokenService),
    tenant: app.get(TenantService),
    rateLimits: app.get(RateLimitService),
    qr: app.get(QrService),
    menu: app.get(MenuService),
    close: async () => {
      await app.close();
    },
  };
}
