import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { Logger } from 'pino';
import type { Metrics } from './metrics.js';

export interface HttpServerHandle {
  port: number;
  close: () => Promise<void>;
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

/** `/metrics` on 3102 (infra/prometheus.yml) and a Redis-aware `/health`. */
export async function startMetricsServer(options: {
  port: number;
  metrics: Metrics;
  redisPing: () => Promise<boolean>;
  logger: Logger;
}): Promise<HttpServerHandle> {
  const server: Server = createServer((request, response) => {
    const url = request.url ?? '/';
    if (url === '/metrics') {
      const body = options.metrics.render();
      response.writeHead(200, {
        'content-type': 'text/plain; version=0.0.4; charset=utf-8',
        'content-length': Buffer.byteLength(body),
      });
      response.end(body);
      return;
    }
    if (url === '/health' || url === '/healthz') {
      void options
        .redisPing()
        .catch(() => false)
        .then((redis) => {
          sendJson(response, redis ? 200 : 503, {
            status: redis ? 'ok' : 'degraded',
            checks: { redis: redis ? 'up' : 'down' },
            uptime_seconds: Math.round(process.uptime()),
          });
        });
      return;
    }
    sendJson(response, 404, { status: 'not_found' });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });
  options.logger.info({ port: options.port }, 'voice metrics server listening');

  return {
    port: options.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
