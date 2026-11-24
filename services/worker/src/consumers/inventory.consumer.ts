import { and, eq, inArray, ne, sql } from '@rms/db/drizzle';
import {
  Decimal,
  branchInventory,
  ingredients,
  inventoryMovements,
  orderItems,
  orders,
  recipeItems,
  recipes,
} from '@rms/db/drizzle';
import type { DatabaseClient, Transaction } from '@rms/db/drizzle';
import { appendEvent } from '../core/outbox.js';
import { withBranchTenant } from '../core/db.js';
import type { ConsumerDefinition } from '../core/stream-consumer.js';

export interface RecipeForDeduction {
  menuItemId: string;
  items: Array<{ ingredientId: string; qtyPerPortion: Decimal }>;
}

/**
 * Aggregate recipe × ordered quantity per ingredient. Pure and exported so the
 * arithmetic is tested without Postgres.
 */
export function computeIngredientQuantities(
  recipesForItems: RecipeForDeduction[],
  lines: Array<{ menuItemId: string; qty: number }>,
): Map<string, Decimal> {
  const byItem = new Map(recipesForItems.map((recipe) => [recipe.menuItemId, recipe]));
  const totals = new Map<string, Decimal>();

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

export function createInventoryConsumer(db: DatabaseClient): ConsumerDefinition {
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

      await withBranchTenant(db, branchId, async (tx) => {
        const order = await findOrder(tx, payload.order_id);
        if (!order) throw new Error(`order ${payload.order_id} not found for deduction`);

        const firedItems = await tx
          .select({
            id: orderItems.id,
            menuItemId: orderItems.menuItemId,
            qty: orderItems.qty,
          })
          .from(orderItems)
          .where(
            and(
              eq(orderItems.orderId, payload.order_id),
              inArray(orderItems.id, lineIds),
              ne(orderItems.status, 'voided'),
            ),
          );
        if (firedItems.length === 0) {
          context.metrics.inc('rms_worker_inventory_deductions_total', {
            outcome: 'skipped_no_fired_lines',
          });
          return;
        }

        const menuItemIds = [...new Set(firedItems.map((item) => item.menuItemId))];
        const recipeRows = await tx
          .select({
            menuItemId: recipes.menuItemId,
            ingredientId: recipeItems.ingredientId,
            qtyPerPortion: recipeItems.qtyPerPortion,
          })
          .from(recipes)
          .innerJoin(recipeItems, eq(recipeItems.recipeId, recipes.id))
          .where(and(inArray(recipes.menuItemId, menuItemIds), eq(recipes.isCurrent, true)));

        const byItem = new Map<string, RecipeForDeduction>();
        for (const row of recipeRows) {
          const entry = byItem.get(row.menuItemId) ?? {
            menuItemId: row.menuItemId,
            items: [],
          };
          entry.items.push({
            ingredientId: row.ingredientId,
            qtyPerPortion: new Decimal(row.qtyPerPortion),
          });
          byItem.set(row.menuItemId, entry);
        }

        const quantities = computeIngredientQuantities(
          [...byItem.values()],
          firedItems.map((item) => ({ menuItemId: item.menuItemId, qty: item.qty })),
        );

        if (quantities.size === 0) {
          context.metrics.inc('rms_worker_inventory_deductions_total', {
            outcome: 'skipped_no_recipe',
          });
          return;
        }

        for (const [ingredientId, qty] of quantities) {
          const existing = await tx
            .select({ id: inventoryMovements.id })
            .from(inventoryMovements)
            .where(
              and(
                eq(inventoryMovements.branchId, branchId),
                eq(inventoryMovements.ingredientId, ingredientId),
                eq(inventoryMovements.movementType, 'sale'),
                sql`${inventoryMovements.reference}->>'event_id' = ${envelope.id.toString()}`,
              ),
            )
            .limit(1);
          if (existing.length > 0) continue;

          const [after] = await tx
            .insert(branchInventory)
            .values({
              branchId,
              ingredientId,
              qtyOnHand: qty.negated().toFixed(3),
              reorderLevel: '0',
            })
            .onConflictDoUpdate({
              target: [branchInventory.branchId, branchInventory.ingredientId],
              set: {
                qtyOnHand: sql`${branchInventory.qtyOnHand} - ${qty.toFixed(3)}`,
                updatedAt: new Date(),
              },
            })
            .returning({
              qtyOnHand: branchInventory.qtyOnHand,
              reorderLevel: branchInventory.reorderLevel,
            });
          if (!after) throw new Error('branch inventory upsert returned no row');

          const previous = new Decimal(after.qtyOnHand).plus(qty);

          await tx.insert(inventoryMovements).values({
            branchId,
            ingredientId,
            delta: qty.negated().toFixed(3),
            movementType: 'sale',
            reference: {
              event_id: envelope.id,
              order_id: order.id,
              line_ids: firedItems.map((item) => item.id),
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
            new Decimal(after.qtyOnHand).lessThanOrEqualTo(after.reorderLevel);
          if (crossedBelow) {
            const [ingredient] = await tx
              .select({ name: ingredients.name, unit: ingredients.unit })
              .from(ingredients)
              .where(eq(ingredients.id, ingredientId))
              .limit(1);
            await appendEvent(tx, {
              aggregateType: 'ingredient',
              aggregateId: ingredientId,
              eventType: 'inventory.low_stock',
              branchId,
              payload: {
                ingredient_id: ingredientId,
                name: ingredient?.name ?? ingredientId,
                qty_on_hand: after.qtyOnHand,
                reorder_level: after.reorderLevel,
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

async function findOrder(tx: Transaction, orderId: string): Promise<{ id: string } | null> {
  const [order] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  return order ?? null;
}
