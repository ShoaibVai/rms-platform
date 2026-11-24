import { Injectable } from '@nestjs/common';
import { Prisma as PrismaNs } from '@prisma/client';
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

function qty(value: PrismaNs.Decimal): string {
  return value.toFixed(3);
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [ingredients, stock] = await Promise.all([
        tx.ingredient.findMany({
          where: { orgId, isActive: true },
          orderBy: { name: 'asc' },
        }),
        tx.branchInventory.findMany({ where: { branchId } }),
      ]);
      const byIngredient = new Map(stock.map((row) => [row.ingredientId, row]));
      const levels = ingredients.map((ingredient) => {
        const row = byIngredient.get(ingredient.id);
        const onHand = row?.qtyOnHand ?? new PrismaNs.Decimal(0);
        const reorder = row?.reorderLevel ?? new PrismaNs.Decimal(0);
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx.inventoryMovement.findMany({
        where: { branchId },
        orderBy: { occurredAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 200),
        include: { ingredient: { select: { name: true } } },
      });
      return {
        movements: rows.map((row) => ({
          id: row.id.toString(),
          ingredient_id: row.ingredientId,
          name: row.ingredient.name,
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
      delta: new PrismaNs.Decimal(input.dto.delta),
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
      delta: new PrismaNs.Decimal(input.dto.qty).neg(),
      movementType: 'waste',
      reason: input.dto.reason,
    });
  }

  private async applyDelta(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: { ingredient_id: string };
    delta: PrismaNs.Decimal;
    movementType: 'adjust' | 'waste';
    reason: string;
  }): Promise<InventoryLevel> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const ingredient = await tx.ingredient.findFirst({
          where: { id: input.dto.ingredient_id, orgId: input.orgId, isActive: true },
        });
        if (!ingredient) throw notFound('Ingredient not found');

        const current = await tx.branchInventory.findUnique({
          where: {
            branchId_ingredientId: {
              branchId: input.branchId,
              ingredientId: ingredient.id,
            },
          },
        });
        const nextQty = (current?.qtyOnHand ?? new PrismaNs.Decimal(0)).add(input.delta);

        await tx.branchInventory.upsert({
          where: {
            branchId_ingredientId: {
              branchId: input.branchId,
              ingredientId: ingredient.id,
            },
          },
          create: {
            branchId: input.branchId,
            ingredientId: ingredient.id,
            qtyOnHand: nextQty,
            reorderLevel: current?.reorderLevel ?? new PrismaNs.Decimal(0),
          },
          update: { qtyOnHand: nextQty },
        });

        await tx.inventoryMovement.create({
          data: {
            branchId: input.branchId,
            ingredientId: ingredient.id,
            delta: input.delta,
            movementType: input.movementType === 'adjust' ? 'adjustment' : input.movementType,
            reference: { reason: input.reason },
            staffId: input.staffId,
          },
        });

        await this.outbox.append(tx, {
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

        const reorder = current?.reorderLevel ?? new PrismaNs.Decimal(0);
        if (reorder.gt(0) && nextQty.lte(reorder)) {
          await this.outbox.append(tx, {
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

        await this.audit.record(tx, {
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
