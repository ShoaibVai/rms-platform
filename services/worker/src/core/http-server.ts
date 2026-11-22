import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { Logger } from 'pino';
import type { Metrics } from './metrics.js';

export interface HealthCheck {
  database: () => Promise<boolean>;
  redis: () => Promise<boolean>;
}

export interface HttpServerHandle {
  close: () => Promise<void>;
  port: number;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  response.end(payload);
}

/**
 * `/health` for compose/orchestrator probes and `/metrics` for Prometheus
 * (worker :3101, infra/prometheus.yml). Internal-only ports; never proxied.
 */
export async function startHttpServer(options: {
  port: number;
  metrics: Metrics;
  checks: HealthCheck;
  logger: Logger;
}): Promise<HttpServerHandle> {
  const { port, metrics, checks, logger } = options;

  const server: Server = createServer((request, response) => {
    const url = request.url ?? '/';

    if (url === '/metrics') {
      const body = metrics.render();
      response.writeHead(200, {
        'content-type': 'text/plain; version=0.0.4; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
      });
      response.end(body);
      return;
    }

    if (url === '/health' || url === '/healthz') {
      void (async () => {
        const [database, redis] = await Promise.all([
          checks.database().catch(() => false),
          checks.redis().catch(() => false),
        ]);
        const healthy = database && redis;
        sendJson(response, healthy ? 200 : 503, {
          status: healthy ? 'ok' : 'degraded',
          checks: { database: database ? 'up' : 'down', redis: redis ? 'up' : 'down' },
          uptime_seconds: Math.round(process.uptime()),
        });
      })();
      return;
    }

    sendJson(response, 404, { status: 'not_found' });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });

  logger.info({ port }, 'worker http server listening');

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
