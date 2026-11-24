import { createHash } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { IDEMPOTENCY_KEY_PATTERN } from '../platform/constants.js';
import { currentRequestContext } from '../platform/request-context.js';
import { badRequest, requestInProgress } from '../platform/problems.js';
import type { HonoContainer } from './container.js';

interface StoredOutcome {
  state: 'in_flight' | 'done';
  status?: number;
  body?: unknown;
}

function actorScope(): string {
  const actor = currentRequestContext()?.actor;
  if (!actor) return 'anonymous';
  switch (actor.kind) {
    case 'guest':
      return `guest:${actor.guestSessionId}`;
    case 'staff':
      return `staff:${actor.staffId}`;
    case 'service':
      return `service:${actor.name}`;
  }
}

/**
 * Hono equivalent of `IdempotencyInterceptor` (ADR-006, AGENTS §5E).
 *
 * Mounted after authentication so the replay key is scoped to the actor. The
 * first request locks the key in Redis, runs the handler and stores the status +
 * JSON body for the same TTL; a replay returns the identical body with
 * `Idempotent-Replay: true`, and a concurrent duplicate is `409 request-in-progress`.
 * Failures release the lock so the client can retry.
 */
export function idempotency(container: HonoContainer): MiddlewareHandler {
  return async (c, next) => {
    const method = c.req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();

    const key = c.req.header('idempotency-key');
    if (!key) return next();
    if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw badRequest('Idempotency-Key must be a UUID', { header: 'Idempotency-Key' });
    }

    const ttl = container.config.env.IDEMPOTENCY_TTL_SECONDS;
    const scope = `${method}:${c.req.path}:${actorScope()}`;
    const redisKey = `rms:idem:${createHash('sha256').update(`${scope}:${key}`).digest('hex')}`;

    const locked = await container.redis.set(
      redisKey,
      JSON.stringify({ state: 'in_flight' } satisfies StoredOutcome),
      'EX',
      ttl,
      'NX',
    );

    if (locked !== 'OK') {
      const existing = await container.redis.get(redisKey);
      if (existing) {
        const stored = JSON.parse(existing) as StoredOutcome;
        if (stored.state === 'done') {
          c.header('Idempotent-Replay', 'true');
          const status = (stored.status ?? 200) as 200;
          if (stored.body === null || stored.body === undefined) return c.body(null, status);
          return c.body(JSON.stringify(stored.body), status, {
            'content-type': 'application/json; charset=UTF-8',
          });
        }
      }
      throw requestInProgress();
    }

    try {
      await next();

      const contentType = c.res.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        // Only JSON responses are replayable; drop the lock instead of storing a shape
        // that a replay could not reproduce byte for byte.
        await container.redis.del(redisKey);
        return;
      }

      const text = await c.res.clone().text();
      const body: unknown = text ? (JSON.parse(text) as unknown) : null;
      await container.redis.set(
        redisKey,
        JSON.stringify({ state: 'done', status: c.res.status, body } satisfies StoredOutcome),
        'EX',
        ttl,
      );
    } catch (error) {
      await container.redis.del(redisKey).catch(() => undefined);
      throw error;
    }
  };
}
