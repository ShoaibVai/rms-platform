import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import type { DatabaseClient } from '@rms/db/drizzle';
import type { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.service.js';
import { DATABASE, REDIS } from '../config/tokens.js';
import { AppLogger } from '../platform/logger.service.js';
import { RateLimitService } from '../platform/rate-limit.service.js';
import { TenantService } from '../platform/tenant.service.js';
import { TokenService } from '../auth/token.service.js';
import { AuthService } from '../auth/auth.service.js';
import { RolesService } from '../auth/roles.service.js';
import { QrService } from '../qr/qr.service.js';
import { MenuService } from '../menu/menu.service.js';
import { CartService } from '../cart/cart.service.js';
import { KdsService } from '../kds/kds.service.js';
import { FloorService } from '../floor/floor.service.js';
import { InternalCartService } from '../internal/internal-cart.service.js';
import { VoiceService } from '../voice/voice.service.js';
import { OrderingService } from '../ordering/ordering.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { TenancyService } from '../tenancy/tenancy.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { RecipesService } from '../recipes/recipes.service.js';
import { ProcurementService } from '../procurement/procurement.service.js';
import { CrmService } from '../crm/crm.service.js';
import { ReservationsService } from '../reservations/reservations.service.js';
import { ReportsService } from '../reports/reports.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { StaffingService } from '../staffing/staffing.service.js';
import { RealtimeRegistry } from '../events/realtime.registry.js';
import { ReplayService } from '../events/replay.service.js';
import { AppModule } from '../app.module.js';

export interface HonoContainer {
  app: INestApplicationContext;
  config: AppConfig;
  db: DatabaseClient;
  redis: Redis;
  logger: AppLogger;
  tokens: TokenService;
  auth: AuthService;
  roles: RolesService;
  tenant: TenantService;
  rateLimits: RateLimitService;
  qr: QrService;
  menu: MenuService;
  cart: CartService;
  kds: KdsService;
  floor: FloorService;
  internalCart: InternalCartService;
  voice: VoiceService;
  ordering: OrderingService;
  payments: PaymentsService;
  tenancy: TenancyService;
  settings: SettingsService;
  inventory: InventoryService;
  recipes: RecipesService;
  procurement: ProcurementService;
  crm: CrmService;
  reservations: ReservationsService;
  reports: ReportsService;
  reviews: ReviewsService;
  staffing: StaffingService;
  realtime: RealtimeRegistry;
  replay: ReplayService;
  close: () => Promise<void>;
}

/**
 * Nest is used only as a DI container in the Hono slice. No HTTP adapter,
 * controller or Socket.IO gateway is created here, and the long-running
 * stream consumers are disabled so only the real API/worker own them.
 */
export interface HonoContainerOptions {
  /**
   * Only the process that serves Socket.IO may consume `rms:events`; during the
   * dual-run window the Nest API owns live fan-out, so this defaults to false.
   */
  socketEmitter?: boolean;
}

export async function createHonoContainer(
  options: HonoContainerOptions = {},
): Promise<HonoContainer> {
  process.env.SOCKET_EMITTER_ENABLED = options.socketEmitter ? 'true' : 'false';
  process.env.OUTBOX_RELAY_IN_API = 'false';

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const config = app.get(AppConfig);
  const db = app.get<DatabaseClient>(DATABASE);
  const redis = app.get<Redis>(REDIS);
  return {
    app,
    config,
    db,
    redis,
    logger: app.get(AppLogger),
    tokens: app.get(TokenService),
    auth: app.get(AuthService),
    roles: app.get(RolesService),
    tenant: app.get(TenantService),
    rateLimits: app.get(RateLimitService),
    qr: app.get(QrService),
    menu: app.get(MenuService),
    cart: app.get(CartService),
    kds: app.get(KdsService),
    floor: app.get(FloorService),
    internalCart: app.get(InternalCartService),
    voice: app.get(VoiceService),
    ordering: app.get(OrderingService),
    payments: app.get(PaymentsService),
    tenancy: app.get(TenancyService),
    settings: app.get(SettingsService),
    inventory: app.get(InventoryService),
    recipes: app.get(RecipesService),
    procurement: app.get(ProcurementService),
    crm: app.get(CrmService),
    reservations: app.get(ReservationsService),
    reports: app.get(ReportsService),
    reviews: app.get(ReviewsService),
    staffing: app.get(StaffingService),
    realtime: app.get(RealtimeRegistry),
    replay: app.get(ReplayService),
    close: async () => {
      await app.close();
    },
  };
}
