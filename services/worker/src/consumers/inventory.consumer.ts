import { Prisma } from '@rms/db';
import type { PrismaClient } from '@rms/db';
import { appendEvent } from '../core/outbox.js';
import { withBranchTenant } from '../core/db.js';
import type { ConsumerDefinition } from '../core/stream-consumer.js';

export interface RecipeForDeduction {
  menuItemId: string;
  items: Array<{ ingredientId: string; qtyPerPortion: Prisma.Decimal }>;
}

/**
 * Aggregate recipe × ordered quantity per ingredient. Pure and exported so the
 * arithmetic is tested without Postgres.
 */
export function computeIngredientQuantities(
  recipes: RecipeForDeduction[],
  lines: Array<{ menuItemId: string; qty: number }>,
): Map<string, Prisma.Decimal> {
  const byItem = new Map(recipes.map((recipe) => [recipe.menuItemId, recipe]));
  const totals = new Map<string, Prisma.Decimal>();

  for (const line of lines) {
    const recipe = byItem.get(line.menuItemId);
    if (!recipe) continue;
    for (const item of recipe.items) {
      const qty = item.qtyPerPortion.mul(line.qty);
      const previous = totals.get(item.ingredientId);
      totals.set(item.ingredientId, previous ? previous.plus(qty) : qty);
    }
  }
  return totals;
}

export function createInventoryConsumer(prisma: PrismaClient): ConsumerDefinition {
  return {
    name: 'inventory-deduct',
    group: 'worker-inventory',
    async handle(envelope, context) {
      if (envelope.type !== 'order.fired') return;
      const branchId = envelope.branch_id;
      if (!branchId) throw new Error('order.fired without branch_id');

      const payload = envelope.payload as {
        order_id: string;
        lines: Array<{ line_id: string; station: string }>;
      };
      const lineIds = payload.lines.map((line) => line.line_id);
      if (lineIds.length === 0) return;

      await withBranchTenant(prisma, branchId, async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: payload.order_id },
          include: {
            items: {
              where: { id: { in: lineIds }, status: { not: 'voided' } },
              select: { menuItemId: true, qty: true, id: true },
            },
          },
        });
        if (!order) throw new Error(`order ${payload.order_id} not found for deduction`);
        if (order.items.length === 0) {
          context.metrics.inc('rms_worker_inventory_deductions_total', {
            outcome: 'skipped_no_fired_lines',
          });
          return;
        }

        const menuItemIds = [...new Set(order.items.map((item) => item.menuItemId))];
        const recipes = await tx.recipe.findMany({
          where: { menuItemId: { in: menuItemIds }, isCurrent: true },
          include: { items: { select: { ingredientId: true, qtyPerPortion: true } } },
        });

        const quantities = computeIngredientQuantities(
          recipes.map((recipe) => ({
            menuItemId: recipe.menuItemId,
            items: recipe.items,
          })),
          order.items.map((item) => ({ menuItemId: item.menuItemId, qty: item.qty })),
        );

        if (quantities.size === 0) {
          context.metrics.inc('rms_worker_inventory_deductions_total', {
            outcome: 'skipped_no_recipe',
          });
          return;
        }

        for (const [ingredientId, qty] of quantities) {
          const existing = await tx.$queryRaw<Array<{ id: bigint }>>`
            SELECT id FROM inventory_movements
            WHERE branch_id = ${branchId}::uuid
              AND ingredient_id = ${ingredientId}::uuid
              AND movement_type = 'sale'
              AND reference->>'event_id' = ${envelope.id.toString()}
            LIMIT 1
          `;
          if (existing.length > 0) continue;

          const after = await tx.branchInventory.upsert({
            where: {
              branchId_ingredientId: { branchId, ingredientId },
            },
            update: { qtyOnHand: { decrement: qty } },
            create: {
              branchId,
              ingredientId,
              qtyOnHand: qty.negated(),
              reorderLevel: new Prisma.Decimal(0),
            },
          });
          const previous = after.qtyOnHand.plus(qty);

          await tx.inventoryMovement.create({
            data: {
              branchId,
              ingredientId,
              delta: qty.negated(),
              movementType: 'sale',
              reference: {
                event_id: envelope.id,
                order_id: order.id,
                line_ids: order.items.map((item) => item.id),
              },
            },
          });

          await appendEvent(tx, {
            aggregateType: 'ingredient',
            aggregateId: ingredientId,
            eventType: 'inventory.deducted',
            branchId,
            payload: {
              ingredient_id: ingredientId,
              qty: qty.toFixed(3),
              order_id: order.id,
            },
          });

          const crossedBelow =
            previous.greaterThan(after.reorderLevel) &&
            after.qtyOnHand.lessThanOrEqualTo(after.reorderLevel);
          if (crossedBelow) {
            const ingredient = await tx.ingredient.findUnique({
              where: { id: ingredientId },
              select: { name: true, unit: true },
            });
            await appendEvent(tx, {
              aggregateType: 'ingredient',
              aggregateId: ingredientId,
              eventType: 'inventory.low_stock',
              branchId,
              payload: {
                ingredient_id: ingredientId,
                name: ingredient?.name ?? ingredientId,
                qty_on_hand: after.qtyOnHand.toFixed(3),
                reorder_level: after.reorderLevel.toFixed(3),
                unit: ingredient?.unit,
              },
            });
          }
        }

        context.metrics.inc(
          'rms_worker_inventory_deductions_total',
          { outcome: 'deducted' },
          quantities.size,
        );
      });
    },
  };
}
