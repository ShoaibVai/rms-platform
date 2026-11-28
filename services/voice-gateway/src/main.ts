import 'dotenv/config';
import { loadVoiceEnv } from './config/env.js';
import { createLogger } from './core/logger.js';
import { Metrics } from './core/metrics.js';
import { createRedis } from './core/redis.js';
import { startMetricsServer } from './core/http-server.js';
import { InternalClient } from './internal/client.js';
import { VoiceWsServer } from './ws/session-server.js';
import { MenuEventSubscriber } from './menu/subscriber.js';
import { CartEventSubscriber } from './cart/subscriber.js';

async function main(): Promise<void> {
  const env = loadVoiceEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const metrics = new Metrics();
  const redis = createRedis(env.REDIS_URL);
  const client = new InternalClient(env.API_INTERNAL_URL, env.INTERNAL_SERVICE_TOKEN);

  const wsServer = new VoiceWsServer(env, redis, client, metrics, logger);
  const menuSubscriber = new MenuEventSubscriber(
    redis,
    metrics,
    logger,
    {
      group: env.VOICE_MENU_GROUP,
      consumerName: `voice-${process.pid}`,
      stream: 'rms:events',
    },
    {
      onSoldOut: (branchId, item) => wsServer.onSoldOut(branchId, item),
      onRestored: (branchId, item) => wsServer.onRestored(branchId, item),
    },
  );

  const cartSubscriber = new CartEventSubscriber(
    redis,
    metrics,
    logger,
    {
      group: env.VOICE_CART_GROUP,
      consumerName: `voice-cart-${process.pid}`,
      stream: 'rms:events',
    },
    {
      onCartUpdated: (payload) => wsServer.onCartUpdated(payload),
    },
  );

  const metricsServer = await startMetricsServer({
    port: env.VOICE_METRICS_PORT,
    metrics,
    logger,
    redisPing: async () => (await redis.ping()) === 'PONG',
  });

  await wsServer.start();
  await menuSubscriber.start();
  await cartSubscriber.start();
  logger.info(
    {
      wsPort: env.VOICE_WS_PORT,
      metricsPort: env.VOICE_METRICS_PORT,
      stt: env.STT_PROVIDER,
      llm: env.LLM_PROVIDER,
      tts: env.TTS_PROVIDER,
    },
    'voice-gateway started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'voice-gateway shutting down');
    await cartSubscriber.stop();
    await menuSubscriber.stop();
    await wsServer.stop();
    await metricsServer.close().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    logger.info('voice-gateway stopped');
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
  logger.fatal({ err: error }, 'voice-gateway failed to start');
  process.exit(1);
});
