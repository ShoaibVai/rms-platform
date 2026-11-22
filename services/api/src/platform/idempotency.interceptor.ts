import { Inject, Injectable } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import { lastValueFrom, of } from 'rxjs';
import type { Observable } from 'rxjs';
import { AppConfig } from '../config/app-config.service.js';
import { IDEMPOTENCY_KEY_PATTERN } from '../platform/constants.js';
import { badRequest, requestInProgress } from '../platform/problems.js';
import { currentRequestContext } from '../platform/request-context.js';
import { REDIS } from '../config/tokens.js';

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
 * `Idempotency-Key` handling for every mutating request (ADR-006, AGENTS §5E).
 *
 * The first request takes a Redis lock, runs the handler, and stores the status +
 * body for 24 h. A replay with the same key returns the identical body (and
 * `Idempotent-Replay: true`); a concurrent duplicate gets `409 request-in-progress`.
 * Failures release the lock so the client can retry.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: AppConfig,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();

    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') {
      return next.handle();
    }

    const header = request.headers['idempotency-key'];
    const key = Array.isArray(header) ? header[0] : header;
    if (!key) return next.handle();

    if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw badRequest('Idempotency-Key must be a UUID', { header: 'Idempotency-Key' });
    }

    const ttl = this.config.env.IDEMPOTENCY_TTL_SECONDS;
    const scope = `${request.method}:${request.baseUrl}${request.path}:${actorScope()}`;
    const redisKey = `rms:idem:${createHash('sha256').update(`${scope}:${key}`).digest('hex')}`;

    const locked = await this.redis.set(
      redisKey,
      JSON.stringify({ state: 'in_flight' } satisfies StoredOutcome),
      'EX',
      ttl,
      'NX',
    );

    if (locked !== 'OK') {
      const existing = await this.redis.get(redisKey);
      if (existing) {
        const stored = JSON.parse(existing) as StoredOutcome;
        if (stored.state === 'done') {
          response.status(stored.status ?? 200);
          response.setHeader('Idempotent-Replay', 'true');
          return of(stored.body);
        }
      }
      throw requestInProgress();
    }

    try {
      const body = await lastValueFrom(next.handle());
      const status = response.statusCode || 200;
      await this.redis.set(
        redisKey,
        JSON.stringify({ state: 'done', status, body } satisfies StoredOutcome),
        'EX',
        ttl,
      );
      return of(body);
    } catch (error) {
      await this.redis.del(redisKey);
      throw error;
    }
  }
}
