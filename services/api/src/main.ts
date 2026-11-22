import 'reflect-metadata';
import 'dotenv/config';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { pathToFileURL } from 'node:url';
import { AppModule } from './app.module.js';
import { AppConfig } from './config/app-config.service.js';
import { REDIS_PUBLISHER, REDIS_SUBSCRIBER } from './config/tokens.js';
import { RedisIoAdapter } from './events/redis-io.adapter.js';
import { AppLogger } from './platform/logger.service.js';

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  const config = app.get(AppConfig);

  app.useLogger(app.get(AppLogger));
  app.useWebSocketAdapter(
    new RedisIoAdapter(app, app.get(REDIS_PUBLISHER), app.get(REDIS_SUBSCRIBER)),
  );
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableCors({ origin: config.corsOrigins });

  const express = app.getHttpAdapter().getInstance();
  express.set('trust proxy', 1);
  express.disable('x-powered-by');

  app.enableShutdownHooks();
  return app;
}

async function main(): Promise<void> {
  const app = await createApp();
  const config = app.get(AppConfig);
  await app.listen(config.env.API_PORT, '0.0.0.0');
  app.get(AppLogger).log({ port: config.env.API_PORT, env: config.env.NODE_ENV }, 'api listening');
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    // pino is not constructed if bootstrap itself failed; emit one JSON line to stderr
    // so the failure is still machine-readable (AGENTS §6: no console.* in services).
    process.stderr.write(
      `${JSON.stringify({
        level: 60,
        msg: 'api bootstrap failed',
        err:
          error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : { error },
      })}\n`,
    );
    process.exit(1);
  });
}
