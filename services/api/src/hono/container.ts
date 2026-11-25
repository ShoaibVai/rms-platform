import type { DatabaseClient } from '@rms/db/drizzle';
import { createDatabase } from '@rms/db/drizzle';
import { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.service.js';
import { loadEnv } from '../config/env.js';
import { AppLogger } from '../platform/logger.service.js';
import { RateLimitService } from '../platform/rate-limit.service.js';
import { TenantService } from '../platform/tenant.service.js';
import { TokenService } from '../auth/token.service.js';
import { AuthService } from '../auth/auth.service.js';
import { RolesService } from '../auth/roles.service.js';
import { SessionLookupService } from '../auth/session-lookup.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { OutboxRelayService } from '../events/outbox-relay.service.js';
import { RealtimeDispatcher } from '../events/realtime.dispatcher.js';
import { RealtimeRegistry } from '../events/realtime.registry.js';
import { ReplayService } from '../events/replay.service.js';
import { SocketEmitterService } from '../events/socket-emitter.service.js';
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

export interface HonoContainer {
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

export interface HonoContainerOptions {
  /**
   * The Hono process is the only API entrypoint, so it owns live fan-out unless
   * `HONO_SOCKET_EMITTER=false` is set (tests that do not assert sockets do this).
   */
  socketEmitter?: boolean;
}

/** Same options the former Redis provider used: fail fast, bounded retries. */
function createRedis(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

/**
 * Hand-written composition root (ADR-010).
 *
 * Every service is constructed with `new` in dependency order — there is no DI
 * container, decorator metadata or module graph. Long-running consumers
 * (`OutboxRelayService`, `SocketEmitterService`) are started here and stopped by
 * `close()`, which also quits Redis and ends the Drizzle pool.
 */
export async function createHonoContainer(
  options: HonoContainerOptions = {},
): Promise<HonoContainer> {
  // `??` keeps an explicit option authoritative; otherwise honour the env, default ON.
  const emitterEnabled = options.socketEmitter ?? process.env.HONO_SOCKET_EMITTER !== 'false';
  process.env.SOCKET_EMITTER_ENABLED = emitterEnabled ? 'true' : 'false';

  const config = new AppConfig(loadEnv());
  const logger = new AppLogger(config);
  const db = createDatabase({ applicationName: 'rms-api' });
  const redis = createRedis(config.env.REDIS_URL);

  // Cross-cutting singletons.
  const audit = new AuditService();
  const outbox = new OutboxService();
  const tenant = new TenantService(db);
  const rateLimits = new RateLimitService(redis);

  // Auth chain: token minting → lookups → permission cache → facades.
  const tokens = new TokenService(config);
  const sessionLookup = new SessionLookupService(db);
  const roles = new RolesService(redis, tenant);
  const auth = new AuthService(sessionLookup, tokens, roles, tenant);
  const qr = new QrService(sessionLookup, tokens, tenant);

  // Domain facades. Order matters only for constructor arguments, never side effects.
  const tenancy = new TenancyService(tenant, audit);
  const menu = new MenuService(tenant, audit, outbox, logger);
  const floor = new FloorService(tenant, outbox, audit);
  const ordering = new OrderingService(tenant, menu, floor, tenancy, outbox, audit);
  const cart = new CartService(tenant, menu, ordering, tenancy, outbox);
  const internalCart = new InternalCartService(redis, cart, menu, ordering, tenant);
  const kds = new KdsService(tenant, ordering, audit, outbox);
  const voice = new VoiceService(db, tokens, tenant, menu, outbox, audit);
  const payments = new PaymentsService(config, tenant, ordering, outbox, audit, logger, db);

  const inventory = new InventoryService(tenant, audit, outbox);
  const recipes = new RecipesService(tenant, audit);
  const procurement = new ProcurementService(tenant, audit, outbox);
  const crm = new CrmService(tenant, audit);
  const reservations = new ReservationsService(tenant, audit, outbox);
  const reports = new ReportsService(tenant);
  const reviews = new ReviewsService(tenant, audit);
  const settings = new SettingsService(tenant, audit);
  const staffing = new StaffingService(tenant, audit);

  // Realtime: registry ← dispatcher ← stream consumer; replay reads the outbox.
  const realtime = new RealtimeRegistry();
  const replay = new ReplayService(db);
  const dispatcher = new RealtimeDispatcher(realtime);
  const outboxRelay = new OutboxRelayService(config, db, redis, logger);
  const emitter = new SocketEmitterService(config, redis, dispatcher, logger);

  try {
    // The relay re-checks `OUTBOX_RELAY_IN_API` and no-ops when the worker owns it.
    outboxRelay.start();
    await emitter.start();
  } catch (error) {
    outboxRelay.stop();
    await redis.quit().catch(() => undefined);
    await db.$client.end().catch(() => undefined);
    throw error;
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    outboxRelay.stop();
    await emitter.stop();
    // Socket.IO's Redis adapter clients are closed by `io.close()` before this runs.
    await redis.quit().catch(() => undefined);
    await db.$client.end();
  };

  return {
    config,
    db,
    redis,
    logger,
    tokens,
    auth,
    roles,
    tenant,
    rateLimits,
    qr,
    menu,
    cart,
    kds,
    floor,
    internalCart,
    voice,
    ordering,
    payments,
    tenancy,
    settings,
    inventory,
    recipes,
    procurement,
    crm,
    reservations,
    reports,
    reviews,
    staffing,
    realtime,
    replay,
    close,
  };
}
