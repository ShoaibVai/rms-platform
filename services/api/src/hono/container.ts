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
import { AuthService } from '../auth/auth.service.js';
import { RolesService } from '../auth/roles.service.js';
import { QrService } from '../qr/qr.service.js';
import { MenuService } from '../menu/menu.service.js';
import { KdsService } from '../kds/kds.service.js';
import { FloorService } from '../floor/floor.service.js';
import { InternalCartService } from '../internal/internal-cart.service.js';
import { VoiceService } from '../voice/voice.service.js';
import { OrderingService } from '../ordering/ordering.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { AppModule } from '../app.module.js';

export interface HonoContainer {
  app: INestApplicationContext;
  config: AppConfig;
  prisma: PrismaClient;
  redis: Redis;
  logger: AppLogger;
  tokens: TokenService;
  auth: AuthService;
  roles: RolesService;
  tenant: TenantService;
  rateLimits: RateLimitService;
  qr: QrService;
  menu: MenuService;
  kds: KdsService;
  floor: FloorService;
  internalCart: InternalCartService;
  voice: VoiceService;
  ordering: OrderingService;
  payments: PaymentsService;
  close: () => Promise<void>;
}

/**
 * Nest is used only as a DI container in the Hono slice. No HTTP adapter,
 * controller or Socket.IO gateway is created here, and the long-running
 * stream consumers are disabled so only the real API/worker own them.
 */
export async function createHonoContainer(): Promise<HonoContainer> {
  process.env.SOCKET_EMITTER_ENABLED ??= 'false';
  process.env.OUTBOX_RELAY_IN_API = 'false';

  const app = await NestFactory.createApplicationContext(AppModule, {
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
    auth: app.get(AuthService),
    roles: app.get(RolesService),
    tenant: app.get(TenantService),
    rateLimits: app.get(RateLimitService),
    qr: app.get(QrService),
    menu: app.get(MenuService),
    kds: app.get(KdsService),
    floor: app.get(FloorService),
    internalCart: app.get(InternalCartService),
    voice: app.get(VoiceService),
    ordering: app.get(OrderingService),
    payments: app.get(PaymentsService),
    close: async () => {
      await app.close();
    },
  };
}
