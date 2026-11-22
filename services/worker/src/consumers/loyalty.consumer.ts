import { Prisma } from '@rms/db';
import type { PrismaClient } from '@rms/db';
import { withBranchTenant } from '../core/db.js';
import type { ConsumerDefinition } from '../core/stream-consumer.js';

export interface LoyaltyPolicy {
  pointsPerCurrencyUnit: number;
  silverPoints: number;
  goldPoints: number;
}

export function pointsForTotal(total: Prisma.Decimal, policy: LoyaltyPolicy): number {
  const points = new Prisma.Decimal(total).mul(policy.pointsPerCurrencyUnit).floor();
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
  prisma: PrismaClient,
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

      await withBranchTenant(prisma, branchId, async (tx, scope) => {
        const order = await tx.order.findUnique({
          where: { id: payload.order_id },
          select: { id: true, guestId: true, total: true },
        });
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

        const existing = await tx.loyaltyTransaction.findFirst({
          where: {
            orgId: scope.orgId,
            accountId: order.guestId,
            orderId: order.id,
            reason: 'order_accrual',
          },
          select: { id: true },
        });
        if (existing) {
          context.metrics.inc('rms_worker_loyalty_total', { outcome: 'duplicate' });
          return;
        }

        const account = await tx.loyaltyAccount.upsert({
          where: { orgId_guestId: { orgId: scope.orgId, guestId: order.guestId } },
          update: { points: { increment: points } },
          create: { orgId: scope.orgId, guestId: order.guestId, points, tier: 'bronze' },
          select: { points: true },
        });

        const tier = tierForPoints(account.points, policy);
        await tx.loyaltyAccount.update({
          where: { orgId_guestId: { orgId: scope.orgId, guestId: order.guestId } },
          data: { tier },
        });

        await tx.loyaltyTransaction.create({
          data: {
            orgId: scope.orgId,
            accountId: order.guestId,
            delta: points,
            reason: 'order_accrual',
            orderId: order.id,
          },
        });

        context.metrics.inc('rms_worker_loyalty_total', { outcome: 'accrued' });
        context.metrics.inc('rms_worker_loyalty_points_total', {}, points);
      });
    },
  };
}
