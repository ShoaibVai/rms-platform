import 'reflect-metadata';
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import type { Server as HttpServer } from 'node:http';
import { createAdaptorServer } from '@hono/node-server';
import { createHonoApp } from './app.js';
import { createHonoContainer } from './container.js';
import { attachRealtime } from './realtime.js';

/**
 * Hono entrypoint — the only API process. It serves REST + Socket.IO, and the
 * Nest DI container is created inside `createHonoContainer` only to resolve the
 * existing Drizzle/RLS services.
 */
export async function startHono(): Promise<void> {
  const container = await createHonoContainer();
  const app = createHonoApp(container);
  const server = createAdaptorServer({ fetch: app.fetch }) as unknown as HttpServer;
  const io = attachRealtime(container, server);

  await new Promise<void>((resolve) => {
    server.listen(container.config.env.API_PORT, () => resolve());
  });
  container.logger.log({ port: container.config.env.API_PORT }, 'api listening with socket.io');

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    container.logger.log({ signal }, 'api shutting down');
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await container.close().catch(() => undefined);
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void shutdown(signal).finally(() => process.exit(0));
    });
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  startHono().catch((error: unknown) => {
    process.stderr.write(
      `${JSON.stringify({
        level: 60,
        msg: 'api failed',
        err: error instanceof Error ? { name: error.name, message: error.message } : { error },
      })}\n`,
    );
    process.exit(1);
  });
}
