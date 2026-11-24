import { sql } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { pruneDlq } from '../core/dlq.js';
import type { Metrics } from '../core/metrics.js';

export interface RetentionOptions {
  intervalMs: number;
  outboxDays: number;
  voiceDays: number;
  dlqDays: number;
  notificationListKey: string;
}

/**
 * Retention job (ADR-003 + TEC-07 privacy): prune published outbox after 7 days,
 * expired voice transcripts per branch policy (consent_recording is kept), and
 * old DLQ entries. Cross-tenant deletes run through bounded SECURITY DEFINER
 * functions, never with BYPASSRLS.
 */
export class RetentionJob {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: DatabaseClient,
    private readonly redis: Redis,
    private readonly metrics: Metrics,
    private readonly logger: Logger,
    private readonly options: RetentionOptions,
  ) {}

  start(): void {
    this.running = true;
    this.timer = setInterval(() => void this.runOnce(), this.options.intervalMs);
    this.timer.unref();
    const initial = setTimeout(() => void this.runOnce(), 5_000);
    initial.unref();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<void> {
    if (!this.running) return;
    try {
      const outbox = await this.db.execute<{ pruned: string }>(
        sql`SELECT rms_prune_outbox(${this.options.outboxDays})::text AS pruned`,
      );
      const voice = await this.db.execute<{ pruned: string }>(
        sql`SELECT rms_prune_voice_turns(${this.options.voiceDays})::text AS pruned`,
      );
      const dlq = await pruneDlq(this.redis, this.logger, this.options.dlqDays);
      const notifyPending = await this.redis.llen(this.options.notificationListKey);

      const outboxPruned = Number(outbox.rows[0]?.pruned ?? 0);
      const voicePruned = Number(voice.rows[0]?.pruned ?? 0);
      this.metrics.inc('rms_retention_pruned_total', { table: 'outbox_events' }, outboxPruned);
      this.metrics.inc('rms_retention_pruned_total', { table: 'voice_turns' }, voicePruned);
      this.metrics.inc('rms_retention_pruned_total', { table: 'dlq' }, dlq);
      this.metrics.setGauge('rms_notify_pending', notifyPending);

      if (outboxPruned + voicePruned + dlq > 0) {
        this.logger.info({ outboxPruned, voicePruned, dlq }, 'retention sweep completed');
      }
    } catch (error) {
      this.logger.error({ err: error }, 'retention sweep failed');
      this.metrics.inc('rms_retention_failures_total');
    }
  }
}
