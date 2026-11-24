import { and, eq, sql } from '@rms/db/drizzle';
import { Decimal, loyaltyAccounts, loyaltyTransactions, orders } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import { withBranchTenant } from '../core/db.js';
import type { ConsumerDefinition } from '../core/stream-consumer.js';

export interface LoyaltyPolicy {
  pointsPerCurrencyUnit: number;
  silverPoints: number;
  goldPoints: number;
}

export function pointsForTotal(total: Decimal.Value, policy: LoyaltyPolicy): number {
  const points = new Decimal(total).mul(policy.pointsPerCurrencyUnit).floor();
  return points.lessThanOrEqualTo(0) ? 0 : points.toNumber();
}

export function tierForPoints(points: number, policy: LoyaltyPolicy): 'bronze' | 'silver' | 'gold' {
  if (points >= policy.goldPoints) return 'gold';
  if (points >= policy.silverPoints) return 'silver';
  return 'bronze';
}

/**
 * Loyalty accrual on `order.closed` (MGT-12). The ledger row is the source of
 * truth; the account balance is a cached aggregate. Both change in one tx and
 * the `(account, order, reason)` check makes replay a no-op.
 */
export function createLoyaltyConsumer(
  db: DatabaseClient,
  policy: LoyaltyPolicy,
): ConsumerDefinition {
  return {
    name: 'loyalty',
    group: 'worker-loyalty',
    async handle(envelope, context) {
      if (envelope.type !== 'order.closed') return;
      const branchId = envelope.branch_id;
      if (!branchId) throw new Error('order.closed without branch_id');
      const payload = envelope.payload as { order_id: string; totals: { total: string } };

      await withBranchTenant(db, branchId, async (tx, scope) => {
        const [order] = await tx
          .select({ id: orders.id, guestId: orders.guestId, total: orders.total })
          .from(orders)
          .where(eq(orders.id, payload.order_id))
          .limit(1);
        if (!order) throw new Error(`order ${payload.order_id} not found for loyalty`);
        if (!order.guestId) {
          context.metrics.inc('rms_worker_loyalty_total', { outcome: 'skipped_no_guest' });
          return;
        }

        const points = pointsForTotal(order.total, policy);
        if (points === 0) {
          context.metrics.inc('rms_worker_loyalty_total', { outcome: 'skipped_zero_points' });
          return;
        }

        const [existing] = await tx
          .select({ id: loyaltyTransactions.id })
          .from(loyaltyTransactions)
          .where(
            and(
              eq(loyaltyTransactions.orgId, scope.orgId),
              eq(loyaltyTransactions.accountId, order.guestId),
              eq(loyaltyTransactions.orderId, order.id),
              eq(loyaltyTransactions.reason, 'order_accrual'),
            ),
          )
          .limit(1);
        if (existing) {
          context.metrics.inc('rms_worker_loyalty_total', { outcome: 'duplicate' });
          return;
        }

        const [account] = await tx
          .insert(loyaltyAccounts)
          .values({
            orgId: scope.orgId,
            guestId: order.guestId,
            points,
            tier: 'bronze',
          })
          .onConflictDoUpdate({
            target: [loyaltyAccounts.orgId, loyaltyAccounts.guestId],
            set: { points: sql`${loyaltyAccounts.points} + ${points}` },
          })
          .returning({ points: loyaltyAccounts.points });
        if (!account) throw new Error('loyalty account upsert returned no row');

        await tx
          .update(loyaltyAccounts)
          .set({ tier: tierForPoints(account.points, policy) })
          .where(
            and(eq(loyaltyAccounts.orgId, scope.orgId), eq(loyaltyAccounts.guestId, order.guestId)),
          );

        await tx.insert(loyaltyTransactions).values({
          orgId: scope.orgId,
          accountId: order.guestId,
          delta: points,
          reason: 'order_accrual',
          orderId: order.id,
        });

        context.metrics.inc('rms_worker_loyalty_total', { outcome: 'accrued' });
        context.metrics.inc('rms_worker_loyalty_points_total', {}, points);
      });
    },
  };
}
