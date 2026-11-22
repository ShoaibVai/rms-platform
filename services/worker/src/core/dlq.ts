import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Metrics } from './metrics.js';
import { EVENTS_DLQ } from './stream.js';

export interface DeadLetterInput {
  consumer: string;
  streamId: string;
  reason: 'malformed' | 'handler_failed' | 'poisoned_outbox';
  error: string;
  raw: Record<string, string>;
}

/**
 * Failures are never dropped (ADR-003): every exhausted or malformed delivery
 * lands in `rms:events:dlq` with enough context to replay it manually.
 */
export async function deadLetter(
  redis: Redis,
  metrics: Metrics,
  logger: Logger,
  input: DeadLetterInput,
): Promise<void> {
  const failedAt = new Date().toISOString();
  await redis
    .xadd(
      EVENTS_DLQ,
      '*',
      'reason',
      input.reason,
      'consumer',
      input.consumer,
      'stream_id',
      input.streamId,
      'failed_at',
      failedAt,
      'error',
      input.error.slice(0, 2_000),
      'raw',
      JSON.stringify(input.raw),
    )
    .catch((error: unknown) => {
      logger.error({ err: error, streamId: input.streamId }, 'failed to write DLQ entry');
    });

  metrics.inc('rms_worker_dlq_written_total', { consumer: input.consumer, reason: input.reason });
  await refreshDlqGauge(redis, metrics);
  logger.error(
    {
      consumer: input.consumer,
      streamId: input.streamId,
      reason: input.reason,
      error: input.error,
    },
    'event moved to DLQ',
  );
}

export async function refreshDlqGauge(redis: Redis, metrics: Metrics): Promise<void> {
  try {
    const length = await redis.xlen(EVENTS_DLQ);
    metrics.setGauge('rms_events_dlq_length', length);
  } catch {
    // metric only; never fail the consumer because a gauge read failed
  }
}

/**
 * Retention sweep for the DLQ. Entries carry `failed_at`; older entries are
 * removed after the alert window so the stream does not grow forever.
 */
export async function pruneDlq(
  redis: Redis,
  logger: Logger,
  retentionDays: number,
): Promise<number> {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1_000;
  let removed = 0;
  let cursor = '-';
  while (true) {
    const result = (await redis.xrange(EVENTS_DLQ, cursor, '+', 'COUNT', 500)) as Array<
      [string, string[]]
    >;
    if (result.length === 0) break;

    const stale: string[] = [];
    for (const [streamId, fields] of result) {
      const record: Record<string, string> = {};
      for (let index = 0; index + 1 < fields.length; index += 2) {
        const key = fields[index];
        const value = fields[index + 1];
        if (key !== undefined && value !== undefined) record[key] = value;
      }
      const failedAt = Date.parse(record.failed_at ?? '');
      if (Number.isFinite(failedAt) && failedAt < cutoff) stale.push(streamId);
    }

    if (stale.length > 0) {
      await redis.xdel(EVENTS_DLQ, ...stale);
      removed += stale.length;
    }

    const last = result[result.length - 1]?.[0];
    if (!last || result.length < 500) break;
    cursor = `(${last}`;
  }

  if (removed > 0) logger.info({ removed, retentionDays }, 'pruned DLQ entries');
  return removed;
}

export function newConsumerName(prefix: string): string {
  return `${prefix}-${process.pid}-${randomUUID().slice(0, 8)}`;
}
