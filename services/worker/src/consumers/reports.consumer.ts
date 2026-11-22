import type { Redis } from 'ioredis';
import type { ConsumerDefinition } from '../core/stream-consumer.js';

/** Integer minor units from a decimal string without floating-point math. */
export function moneyToMinorUnits(money: string): number {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(money);
  if (!match || match[2] === undefined || match[3] === undefined) {
    throw new Error(`invalid money value: ${money}`);
  }
  const digits = `${match[2]}${match[3]}`;
  const value = Number(digits);
  return match[1] === '-' ? -value : value;
}

export function dailyReportKey(branchId: string, occurredAt: string): string {
  const date = occurredAt.slice(0, 10);
  return `rms:report:daily:${branchId}:${date}`;
}

/**
 * Report rollups (MGT-09/17 batch path). Redis hashes are cheap, idempotent
 * aggregates; the Phase 4 admin reports module reads them (or recomputes from
 * Postgres for arbitrary date ranges). No export artifact is produced here.
 */
export function createReportsConsumer(
  redis: Redis,
  options: { ttlDays: number },
): ConsumerDefinition {
  return {
    name: 'report-rollup',
    group: 'worker-reports',
    async handle(envelope, context) {
      if (envelope.type !== 'order.closed' && envelope.type !== 'payment.captured') return;
      const branchId = envelope.branch_id;
      if (!branchId) throw new Error(`${envelope.type} without branch_id`);

      const seenKey = `rms:report:seen:${envelope.id}`;
      const first = await redis.set(seenKey, '1', 'EX', 7 * 24 * 60 * 60, 'NX');
      if (first !== 'OK') {
        context.metrics.inc('rms_worker_report_rollups_total', { outcome: 'duplicate' });
        return;
      }

      const key = dailyReportKey(branchId, envelope.occurred_at);
      if (envelope.type === 'order.closed') {
        const payload = envelope.payload as { totals: { total: string } };
        await redis
          .multi()
          .hincrby(key, 'orders', 1)
          .hincrby(key, 'sales_minor', moneyToMinorUnits(payload.totals.total))
          .expire(key, options.ttlDays * 24 * 60 * 60)
          .exec();
      } else {
        const payload = envelope.payload as { amount: string; tip_amount: string };
        await redis
          .multi()
          .hincrby(key, 'payments', 1)
          .hincrby(key, 'captured_minor', moneyToMinorUnits(payload.amount))
          .hincrby(key, 'tips_minor', moneyToMinorUnits(payload.tip_amount))
          .expire(key, options.ttlDays * 24 * 60 * 60)
          .exec();
      }

      context.metrics.inc('rms_worker_report_rollups_total', { outcome: 'applied' });
    },
  };
}
