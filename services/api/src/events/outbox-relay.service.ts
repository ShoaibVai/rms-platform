import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { asc, inArray, isNull } from '@rms/db/drizzle';
import { outboxEvents } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.service.js';
import { DATABASE, REDIS } from '../config/tokens.js';
import { AppLogger } from '../platform/logger.service.js';

export const EVENTS_STREAM = 'rms:events';
export const EVENTS_DLQ = 'rms:events:dlq';
export const SOCKET_GROUP = 'api-sockets';

/**
 * Outbox relay (ADR-003). Phase 2 keeps the relay inside `api` so the QR → order →
 * socket path is provable before the worker exists; Phase 3 moves it to `services/worker`
 * and this service becomes a no-op (`OUTBOX_RELAY_IN_API=false`).
 *
 * `outbox_events` is service-owned and has no RLS policy, so the relay reads it with
 * the plain Drizzle client (ADR-011) rather than a tenant transaction.
 */
@Injectable()
export class OutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly config: AppConfig,
    @Inject(DATABASE) private readonly db: DatabaseClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly logger: AppLogger,
  ) {}

  onModuleInit(): void {
    if (!this.config.env.OUTBOX_RELAY_IN_API) {
      this.logger.log('outbox relay disabled (worker owns it)');
      return;
    }
    this.running = true;
    this.timer = setInterval(() => void this.tick(), this.config.env.OUTBOX_POLL_MS);
    this.timer.unref();
    void this.tick();
  }

  onModuleDestroy(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
  }

  /** Also called by tests to drain deterministically. */
  async tick(): Promise<number> {
    if (!this.running && this.timer !== null) return 0;

    const rows = await this.db
      .select()
      .from(outboxEvents)
      .where(isNull(outboxEvents.publishedAt))
      .orderBy(asc(outboxEvents.id))
      .limit(100);
    if (rows.length === 0) return 0;

    const published: number[] = [];
    for (const row of rows) {
      try {
        await this.redis.xadd(
          EVENTS_STREAM,
          `${row.id.toString()}-0`,
          'id',
          row.id.toString(),
          'type',
          row.eventType,
          'branch_id',
          row.branchId ?? '',
          'occurred_at',
          row.occurredAt.toISOString(),
          'payload',
          JSON.stringify(row.payload),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Duplicate stream id means a previous poll already published this row.
        if (!message.includes('equal or smaller')) {
          this.logger.error({ err: error, outboxId: row.id.toString() }, 'outbox publish failed');
          continue;
        }
      }
      published.push(row.id);
    }

    if (published.length > 0) {
      await this.db
        .update(outboxEvents)
        .set({ publishedAt: new Date() })
        .where(inArray(outboxEvents.id, published));
    }
    return published.length;
  }
}
