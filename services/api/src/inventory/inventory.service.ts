import { Injectable } from '@nestjs/common';
import {
  and,
  branchInventory,
  Decimal,
  desc,
  eq,
  ingredients,
  inventoryMovements,
} from '@rms/db/drizzle';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import type { InventoryAdjustDto, InventoryWasteDto } from './dto/inventory.dto.js';

interface InventoryLevel {
  branch_id: string;
  ingredient_id: string;
  name: string;
  unit: string;
  qty_on_hand: string;
  reorder_level: string;
  is_low: boolean;
}

function qty(value: Decimal | string | number): string {
  return new Decimal(value).toFixed(3);
}

/** MGT-02: ingredient-level stock, adjustments, waste and the movement ledger. */
@Injectable()
export class InventoryService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async list(
    orgId: string,
    branchId: string,
    lowOnly: boolean,
  ): Promise<{ levels: InventoryLevel[] }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const ingredientRows = await tx
        .select({
          id: ingredients.id,
          name: ingredients.name,
          unit: ingredients.unit,
        })
        .from(ingredients)
        .where(and(eq(ingredients.orgId, orgId), eq(ingredients.isActive, true)))
        .orderBy(ingredients.name);
      const stock = await tx
        .select({
          ingredientId: branchInventory.ingredientId,
          qtyOnHand: branchInventory.qtyOnHand,
          reorderLevel: branchInventory.reorderLevel,
        })
        .from(branchInventory)
        .where(eq(branchInventory.branchId, branchId));

      const byIngredient = new Map(stock.map((row) => [row.ingredientId, row]));
      const levels = ingredientRows.map((ingredient) => {
        const row = byIngredient.get(ingredient.id);
        const onHand = new Decimal(row?.qtyOnHand ?? 0);
        const reorder = new Decimal(row?.reorderLevel ?? 0);
        return {
          branch_id: branchId,
          ingredient_id: ingredient.id,
          name: ingredient.name,
          unit: ingredient.unit,
          qty_on_hand: qty(onHand),
          reorder_level: qty(reorder),
          is_low: reorder.gt(0) && onHand.lte(reorder),
        };
      });
      return { levels: lowOnly ? levels.filter((level) => level.is_low) : levels };
    });
  }

  async movements(
    orgId: string,
    branchId: string,
    limit = 50,
  ): Promise<{
    movements: Array<{
      id: string;
      ingredient_id: string;
      name: string;
      delta: string;
      movement_type: string;
      reason: string | null;
      occurred_at: string;
    }>;
  }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx
        .select({
          id: inventoryMovements.id,
          ingredientId: inventoryMovements.ingredientId,
          name: ingredients.name,
          delta: inventoryMovements.delta,
          movementType: inventoryMovements.movementType,
          reference: inventoryMovements.reference,
          occurredAt: inventoryMovements.occurredAt,
        })
        .from(inventoryMovements)
        .innerJoin(ingredients, eq(inventoryMovements.ingredientId, ingredients.id))
        .where(eq(inventoryMovements.branchId, branchId))
        .orderBy(desc(inventoryMovements.occurredAt))
        .limit(Math.min(Math.max(limit, 1), 200));
      return {
        movements: rows.map((row) => ({
          id: row.id.toString(),
          ingredient_id: row.ingredientId,
          name: row.name,
          delta: qty(row.delta),
          movement_type: row.movementType,
          reason:
            typeof row.reference === 'object' && row.reference !== null && 'reason' in row.reference
              ? String((row.reference as { reason?: unknown }).reason ?? '')
              : null,
          occurred_at: row.occurredAt.toISOString(),
        })),
      };
    });
  }

  async adjust(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: InventoryAdjustDto;
  }): Promise<InventoryLevel> {
    return this.applyDelta({
      ...input,
      delta: new Decimal(input.dto.delta),
      movementType: 'adjust',
      reason: input.dto.reason,
    });
  }

  async waste(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: InventoryWasteDto;
  }): Promise<InventoryLevel> {
    return this.applyDelta({
      ...input,
      delta: new Decimal(input.dto.qty).neg(),
      movementType: 'waste',
      reason: input.dto.reason,
    });
  }

  private async applyDelta(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: { ingredient_id: string };
    delta: Decimal;
    movementType: 'adjust' | 'waste';
    reason: string;
  }): Promise<InventoryLevel> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [ingredient] = await tx
          .select({
            id: ingredients.id,
            name: ingredients.name,
            unit: ingredients.unit,
          })
          .from(ingredients)
          .where(
            and(
              eq(ingredients.id, input.dto.ingredient_id),
              eq(ingredients.orgId, input.orgId),
              eq(ingredients.isActive, true),
            ),
          )
          .limit(1);
        if (!ingredient) throw notFound('Ingredient not found');

        const [current] = await tx
          .select({
            qtyOnHand: branchInventory.qtyOnHand,
            reorderLevel: branchInventory.reorderLevel,
          })
          .from(branchInventory)
          .where(
            and(
              eq(branchInventory.branchId, input.branchId),
              eq(branchInventory.ingredientId, ingredient.id),
            ),
          )
          .limit(1);
        const nextQty = new Decimal(current?.qtyOnHand ?? 0).add(input.delta);
        const reorder = new Decimal(current?.reorderLevel ?? 0);

        await tx
          .insert(branchInventory)
          .values({
            branchId: input.branchId,
            ingredientId: ingredient.id,
            qtyOnHand: qty(nextQty),
            reorderLevel: qty(reorder),
          })
          .onConflictDoUpdate({
            target: [branchInventory.branchId, branchInventory.ingredientId],
            set: { qtyOnHand: qty(nextQty), updatedAt: new Date() },
          });

        await tx.insert(inventoryMovements).values({
          branchId: input.branchId,
          ingredientId: ingredient.id,
          delta: qty(input.delta),
          movementType: input.movementType === 'adjust' ? 'adjustment' : input.movementType,
          reference: { reason: input.reason },
          staffId: input.staffId,
        });

        await this.outbox.appendDrizzle(tx, {
          aggregateType: 'ingredient',
          aggregateId: ingredient.id,
          eventType: 'inventory.adjusted',
          branchId: input.branchId,
          payload: {
            ingredient_id: ingredient.id,
            delta: qty(input.delta),
            reason: input.reason,
            staff_id: input.staffId,
          },
        });

        if (reorder.gt(0) && nextQty.lte(reorder)) {
          await this.outbox.appendDrizzle(tx, {
            aggregateType: 'ingredient',
            aggregateId: ingredient.id,
            eventType: 'inventory.low_stock',
            branchId: input.branchId,
            payload: {
              ingredient_id: ingredient.id,
              name: ingredient.name,
              qty_on_hand: qty(nextQty),
              reorder_level: qty(reorder),
              unit: ingredient.unit,
            },
          });
        }

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: `inventory.${input.movementType}`,
          entity: 'branch_inventory',
          entityId: ingredient.id,
          after: {
            qty_on_hand: qty(nextQty),
            delta: qty(input.delta),
            reason: input.reason,
          },
        });

        return {
          branch_id: input.branchId,
          ingredient_id: ingredient.id,
          name: ingredient.name,
          unit: ingredient.unit,
          qty_on_hand: qty(nextQty),
          reorder_level: qty(reorder),
          is_low: reorder.gt(0) && nextQty.lte(reorder),
        };
      },
    );
  }
}
