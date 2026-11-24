import { Client } from 'pg';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { inArray, isNull, sql } from '@rms/db/drizzle';
import { outboxEvents } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import type { EventType } from '@rms/shared-types';
import { eventPayloadSchemas, isEventType } from '@rms/shared-types';
import { deadLetter, refreshDlqGauge } from '../core/dlq.js';
import type { Metrics } from '../core/metrics.js';
import { EVENTS_STREAM } from '../core/stream.js';

export interface RelayRow {
  id: number;
  branch_id: string | null;
  event_type: string;
  payload: unknown;
  occurred_at: Date;
}

/**
 * Outbox relay (ADR-003): poll unpublished rows, XADD with `outbox_events.id`
 * as the stream id, then mark published. A Postgres advisory lock makes extra
 * replicas safe; the `rms_outbox` NOTIFY only shortens latency.
 */
export class OutboxRelay {
  private control: Client | null = null;
  private listener: Client | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lockTimer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private lockHeld = false;

  constructor(
    private readonly db: DatabaseClient,
    private readonly redis: Redis,
    private readonly metrics: Metrics,
    private readonly logger: Logger,
    private readonly options: {
      databaseUrl: string;
      pollMs: number;
      batchSize: number;
    },
  ) {}

  async start(): Promise<void> {
    this.running = true;
    await this.connectControl();
    await this.tryLock();
    this.timer = setInterval(() => void this.tick(), this.options.pollMs);
    this.timer.unref();
    this.lockTimer = setInterval(() => void this.tryLock(), 10_000);
    this.lockTimer.unref();
    void this.tick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.lockTimer) clearInterval(this.lockTimer);
    if (this.listener) {
      await this.listener.end().catch(() => undefined);
      this.listener = null;
    }
    if (this.control) {
      await this.control.end().catch(() => undefined);
      this.control = null;
    }
  }

  private async connectControl(): Promise<void> {
    this.control = new Client({ connectionString: this.options.databaseUrl });
    this.control.on('error', (error) => {
      this.logger.error({ err: error }, 'outbox relay control connection error');
      this.lockHeld = false;
    });
    this.control.on('end', () => {
      this.lockHeld = false;
    });
    await this.control.connect();

    this.listener = new Client({ connectionString: this.options.databaseUrl });
    this.listener.on('error', (error) => {
      this.logger.warn({ err: error }, 'outbox relay listener error');
    });
    await this.listener.connect();
    await this.listener.query('LISTEN rms_outbox');
    this.listener.on('notification', () => {
      void this.tick();
    });
  }

  private async tryLock(): Promise<void> {
    if (!this.running || !this.control || this.lockHeld) return;
    try {
      const result = await this.control.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext('rms:outbox:relay')) AS locked`,
      );
      this.lockHeld = result.rows[0]?.locked === true;
      if (this.lockHeld) {
        this.logger.info('outbox relay acquired advisory lock');
        void this.tick();
      } else {
        this.logger.debug('outbox relay is standby (another replica holds the lock)');
      }
    } catch (error) {
      this.logger.warn({ err: error }, 'outbox relay lock attempt failed');
      this.lockHeld = false;
    }
  }

  /** Public for tests: drain one batch. */
  async tick(): Promise<number> {
    if (!this.running || !this.lockHeld || this.ticking) return 0;
    this.ticking = true;
    try {
      const rows = (await this.db
        .select({
          id: outboxEvents.id,
          branch_id: outboxEvents.branchId,
          event_type: outboxEvents.eventType,
          payload: outboxEvents.payload,
          occurred_at: outboxEvents.occurredAt,
        })
        .from(outboxEvents)
        .where(isNull(outboxEvents.publishedAt))
        .orderBy(outboxEvents.id)
        .limit(this.options.batchSize)) as RelayRow[];
      if (rows.length === 0) {
        this.metrics.setGauge('rms_outbox_pending', 0);
        return 0;
      }

      const published: number[] = [];
      for (const row of rows) {
        const eventType = row.event_type;
        const schema = isEventType(eventType) ? eventPayloadSchemas[eventType] : null;
        const parsed = schema?.safeParse(row.payload);
        if (!schema || !parsed?.success) {
          await deadLetter(this.redis, this.metrics, this.logger, {
            consumer: 'outbox-relay',
            streamId: row.id.toString(),
            reason: 'poisoned_outbox',
            error: schema ? 'payload failed zod validation' : `unknown event type ${eventType}`,
            raw: {
              id: row.id.toString(),
              type: eventType,
              branch_id: row.branch_id ?? '',
              occurred_at: row.occurred_at.toISOString(),
              payload: JSON.stringify(row.payload),
            },
          });
          published.push(row.id);
          continue;
        }

        try {
          await this.redis.xadd(
            EVENTS_STREAM,
            `${row.id.toString()}-0`,
            'id',
            row.id.toString(),
            'type',
            eventType as EventType,
            'branch_id',
            row.branch_id ?? '',
            'occurred_at',
            row.occurred_at.toISOString(),
            'payload',
            JSON.stringify(parsed.data),
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!message.includes('equal or smaller')) {
            this.logger.error(
              { err: error, outboxId: row.id.toString() },
              'outbox publish failed; will retry',
            );
            continue;
          }
        }
        published.push(row.id);
        this.metrics.inc('rms_outbox_published_total');
      }

      if (published.length > 0) {
        await this.db
          .update(outboxEvents)
          .set({ publishedAt: new Date() })
          .where(inArray(outboxEvents.id, published));
      }

      const pendingRows = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(outboxEvents)
        .where(isNull(outboxEvents.publishedAt));
      const pending = pendingRows[0]?.count ?? 0;
      this.metrics.setGauge('rms_outbox_pending', pending);
      await refreshDlqGauge(this.redis, this.metrics);
      if (published.length > 0) {
        this.logger.debug({ published: published.length, pending }, 'outbox batch relayed');
      }
      return published.length;
    } catch (error) {
      this.logger.error({ err: error }, 'outbox relay tick failed');
      return 0;
    } finally {
      this.ticking = false;
    }
  }
}
