import 'dotenv/config';
import { sql } from '@rms/db/drizzle';
import { loadWorkerEnv } from './config/env.js';
import { createLogger } from './core/logger.js';
import { Metrics } from './core/metrics.js';
import { createRedis } from './core/redis.js';
import { createDatabase, closeDatabase } from './core/db.js';
import { Dedupe } from './core/dedupe.js';
import { StreamConsumer } from './core/stream-consumer.js';
import { startHttpServer } from './core/http-server.js';
import { OutboxRelay } from './relay/outbox-relay.js';
import { parsePrinterEndpoints, TcpPrinterTransport } from './adapters/printer.js';
import {
  HttpNotificationTransport,
  NoopNotificationTransport,
  NotificationDispatcher,
} from './adapters/notifier.js';
import { createPrintConsumer } from './consumers/print.consumer.js';
import { createInventoryConsumer } from './consumers/inventory.consumer.js';
import { createLoyaltyConsumer } from './consumers/loyalty.consumer.js';
import { createNotifyConsumer } from './consumers/notify.consumer.js';
import { createReportsConsumer } from './consumers/reports.consumer.js';
import { RetentionJob } from './consumers/retention.consumer.js';

async function main(): Promise<void> {
  const env = loadWorkerEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const metrics = new Metrics();
  const redis = createRedis(env.REDIS_URL);
  const db = createDatabase();

  const relay = new OutboxRelay(db, redis, metrics, logger, {
    databaseUrl: env.DATABASE_URL,
    pollMs: env.OUTBOX_POLL_MS,
    batchSize: env.OUTBOX_BATCH,
  });

  const dedupe = new Dedupe(redis, env.DEDUPE_TTL_SECONDS);
  const printerTargets = parsePrinterEndpoints(env.PRINTER_ENDPOINTS);
  const printerTransport = new TcpPrinterTransport(env.PRINT_TIMEOUT_MS);
  const notificationTransport =
    env.NOTIFY_SINK === 'http'
      ? new HttpNotificationTransport({
          email: env.EMAIL_WEBHOOK_URL,
          whatsapp: env.WHATSAPP_API_URL,
          whatsappToken: env.WHATSAPP_API_TOKEN,
        })
      : new NoopNotificationTransport();
  const dispatcher = new NotificationDispatcher(
    redis,
    notificationTransport,
    logger,
    env.NOTIFY_LIST_KEY,
    { persist: env.NOTIFY_SINK !== 'noop', deliver: env.NOTIFY_SINK === 'http' },
  );

  const definitions = [
    createPrintConsumer({
      db,
      transport: printerTransport,
      targets: printerTargets,
    }),
    createInventoryConsumer(db),
    createLoyaltyConsumer(db, {
      pointsPerCurrencyUnit: env.LOYALTY_POINTS_PER_CURRENCY_UNIT,
      silverPoints: env.LOYALTY_SILVER_POINTS,
      goldPoints: env.LOYALTY_GOLD_POINTS,
    }),
    createNotifyConsumer(db, dispatcher),
    createReportsConsumer(redis, { ttlDays: env.REPORT_ROLLUP_TTL_DAYS }),
  ];

  const consumers = definitions.map(
    (definition) =>
      new StreamConsumer(
        redis,
        metrics,
        dedupe,
        definition,
        {
          blockMs: env.WORKER_STREAM_BLOCK_MS,
          claimIdleMs: env.WORKER_STREAM_CLAIM_IDLE_MS,
          maxAttempts: env.DLQ_MAX_ATTEMPTS,
          startId: env.WORKER_STREAM_START_ID,
        },
        logger,
      ),
  );

  const retention = new RetentionJob(db, redis, metrics, logger, {
    intervalMs: env.RETENTION_INTERVAL_MS,
    outboxDays: env.OUTBOX_RETENTION_DAYS,
    voiceDays: env.VOICE_RETENTION_DAYS,
    dlqDays: env.DLQ_RETENTION_DAYS,
    notificationListKey: env.NOTIFY_LIST_KEY,
  });

  const server = await startHttpServer({
    port: env.WORKER_METRICS_PORT,
    metrics,
    logger,
    checks: {
      database: async () => {
        await db.execute(sql`SELECT 1`);
        return true;
      },
      redis: async () => (await redis.ping()) === 'PONG',
    },
  });

  await relay.start();
  for (const consumer of consumers) {
    await consumer.start();
  }
  if (env.RETENTION_ENABLED) retention.start();

  logger.info(
    {
      consumers: definitions.map((definition) => definition.name),
      printers: printerTargets.map((target) => target.raw),
      notifySink: env.NOTIFY_SINK,
      retention: env.RETENTION_ENABLED,
    },
    'worker started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'worker shutting down');
    retention.stop();
    await relay.stop();
    await Promise.all(consumers.map((consumer) => consumer.stop()));
    await server.close().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    await closeDatabase(db).catch(() => undefined);
    logger.info('worker stopped');
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void shutdown(signal).finally(() => process.exit(0));
    });
  }
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'unhandled rejection');
    void shutdown('unhandledRejection').finally(() => process.exit(1));
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception');
    void shutdown('uncaughtException').finally(() => process.exit(1));
  });
}

main().catch((error: unknown) => {
  const logger = createLogger('error');
  logger.fatal({ err: error }, 'worker failed to start');
  process.exit(1);
});
