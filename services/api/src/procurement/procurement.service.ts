import { Injectable } from '@nestjs/common';
import {
  and,
  branchInventory,
  Decimal,
  desc,
  eq,
  inArray,
  ingredients as ingredientsTable,
  inventoryMovements,
  money,
  purchaseOrderItems,
  purchaseOrders,
  sql,
  suppliers,
} from '@rms/db/drizzle';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { conflict, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import type {
  CreatePurchaseOrderDto,
  CreateSupplierDto,
  ReceivePurchaseOrderDto,
} from './dto/procurement.dto.js';

/** MGT-08 / SCR-13: suppliers, purchase orders and goods receipts. */
@Injectable()
export class ProcurementService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async suppliers(orgId: string): Promise<{
    suppliers: Array<{ id: string; name: string; contact: unknown }>;
  }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx
        .select({ id: suppliers.id, name: suppliers.name, contact: suppliers.contact })
        .from(suppliers)
        .where(eq(suppliers.orgId, orgId))
        .orderBy(suppliers.name);
      return {
        suppliers: rows.map((row) => ({ id: row.id, name: row.name, contact: row.contact })),
      };
    });
  }

  async createSupplier(input: {
    orgId: string;
    staffId: string;
    dto: CreateSupplierDto;
  }): Promise<{ id: string; name: string; contact: unknown }> {
    return this.tenant.drizzleTransactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const [created] = await tx
        .insert(suppliers)
        .values({
          orgId: input.orgId,
          name: input.dto.name,
          contact: {
            name: input.dto.contact_name ?? null,
            phone: input.dto.phone ?? null,
          },
        })
        .returning();
      if (!created) throw new Error('supplier insert returned no row');
      await this.audit.recordDrizzle(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'manager',
        action: 'supplier.created',
        entity: 'suppliers',
        entityId: created.id,
        after: { name: created.name },
      });
      return { id: created.id, name: created.name, contact: created.contact };
    });
  }

  async listPurchaseOrders(
    orgId: string,
    branchId: string,
  ): Promise<{
    purchase_orders: Array<{
      id: string;
      supplier_id: string;
      supplier_name: string;
      status: string;
      total: string;
      created_at: string;
      received_at: string | null;
      items: Array<{
        ingredient_id: string;
        name: string;
        unit: string;
        qty_ordered: string;
        qty_received: string;
        unit_cost: string;
      }>;
    }>;
  }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx
        .select({
          id: purchaseOrders.id,
          supplierId: purchaseOrders.supplierId,
          supplierName: suppliers.name,
          status: purchaseOrders.status,
          total: purchaseOrders.total,
          createdAt: purchaseOrders.createdAt,
          receivedAt: purchaseOrders.receivedAt,
        })
        .from(purchaseOrders)
        .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
        .where(eq(purchaseOrders.branchId, branchId))
        .orderBy(desc(purchaseOrders.createdAt))
        .limit(50);

      const poIds = rows.map((row) => row.id);
      const items = poIds.length
        ? await tx
            .select({
              poId: purchaseOrderItems.poId,
              ingredientId: purchaseOrderItems.ingredientId,
              name: ingredientsTable.name,
              unit: ingredientsTable.unit,
              qtyOrdered: purchaseOrderItems.qtyOrdered,
              qtyReceived: purchaseOrderItems.qtyReceived,
              unitCost: purchaseOrderItems.unitCost,
            })
            .from(purchaseOrderItems)
            .innerJoin(ingredientsTable, eq(purchaseOrderItems.ingredientId, ingredientsTable.id))
            .where(inArray(purchaseOrderItems.poId, poIds))
        : [];

      return {
        purchase_orders: rows.map((row) => ({
          id: row.id,
          supplier_id: row.supplierId,
          supplier_name: row.supplierName,
          status: row.status,
          total: money(row.total),
          created_at: row.createdAt.toISOString(),
          received_at: row.receivedAt?.toISOString() ?? null,
          items: items
            .filter((item) => item.poId === row.id)
            .map((item) => ({
              ingredient_id: item.ingredientId,
              name: item.name,
              unit: item.unit,
              qty_ordered: new Decimal(item.qtyOrdered).toFixed(3),
              qty_received: new Decimal(item.qtyReceived).toFixed(3),
              unit_cost: new Decimal(item.unitCost).toFixed(4),
            })),
        })),
      };
    });
  }

  async createPurchaseOrder(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: CreatePurchaseOrderDto;
  }): Promise<{ id: string; total: string; status: string }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [supplier] = await tx
          .select({ id: suppliers.id, name: suppliers.name })
          .from(suppliers)
          .where(and(eq(suppliers.id, input.dto.supplier_id), eq(suppliers.orgId, input.orgId)))
          .limit(1);
        if (!supplier) throw notFound('Supplier not found');

        const ingredientIds = input.dto.items.map((item) => item.ingredient_id);
        const known = await tx
          .select({ id: ingredientsTable.id })
          .from(ingredientsTable)
          .where(
            and(
              inArray(ingredientsTable.id, ingredientIds),
              eq(ingredientsTable.orgId, input.orgId),
              eq(ingredientsTable.isActive, true),
            ),
          );
        if (known.length !== new Set(ingredientIds).size) {
          throw notFound('One or more ingredients not found');
        }

        const total = input.dto.items.reduce(
          (sum, item) => sum.add(new Decimal(item.qty_ordered).mul(item.unit_cost)),
          new Decimal(0),
        );
        const [created] = await tx
          .insert(purchaseOrders)
          .values({
            branchId: input.branchId,
            supplierId: supplier.id,
            status: 'sent',
            total: total.toFixed(2),
          })
          .returning({
            id: purchaseOrders.id,
            total: purchaseOrders.total,
            status: purchaseOrders.status,
          });
        if (!created) throw new Error('purchase order insert returned no row');

        await tx.insert(purchaseOrderItems).values(
          input.dto.items.map((item) => ({
            poId: created.id,
            ingredientId: item.ingredient_id,
            qtyOrdered: item.qty_ordered,
            unitCost: item.unit_cost,
          })),
        );

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: 'purchase_order.created',
          entity: 'purchase_orders',
          entityId: created.id,
          after: { supplier: supplier.name, total: money(total), lines: input.dto.items.length },
        });
        return { id: created.id, total: money(created.total), status: created.status };
      },
    );
  }

  async receivePurchaseOrder(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    poId: string;
    dto: ReceivePurchaseOrderDto;
  }): Promise<{ id: string; status: string }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [po] = await tx
          .select({ id: purchaseOrders.id, status: purchaseOrders.status })
          .from(purchaseOrders)
          .where(
            and(eq(purchaseOrders.id, input.poId), eq(purchaseOrders.branchId, input.branchId)),
          )
          .limit(1);
        if (!po) throw notFound('Purchase order not found');
        if (po.status === 'received' || po.status === 'cancelled') {
          throw conflict('po-closed', 'Purchase order is closed', 'Nothing more to receive.');
        }

        const lines = await tx
          .select({
            id: purchaseOrderItems.id,
            ingredientId: purchaseOrderItems.ingredientId,
            qtyReceived: purchaseOrderItems.qtyReceived,
          })
          .from(purchaseOrderItems)
          .where(eq(purchaseOrderItems.poId, po.id));
        const byIngredient = new Map(lines.map((line) => [line.ingredientId, line]));

        for (const received of input.dto.items) {
          const line = byIngredient.get(received.ingredient_id);
          if (!line) throw notFound('Ingredient is not on this purchase order');
          const qty = new Decimal(received.qty_received);
          if (qty.lte(0)) continue;
          const qtyText = qty.toFixed(3);

          await tx
            .update(purchaseOrderItems)
            .set({ qtyReceived: new Decimal(line.qtyReceived).add(qty).toFixed(3) })
            .where(eq(purchaseOrderItems.id, line.id));

          await tx.insert(inventoryMovements).values({
            branchId: input.branchId,
            ingredientId: received.ingredient_id,
            delta: qtyText,
            movementType: 'purchase',
            reference: { purchase_order_id: po.id },
            staffId: input.staffId,
          });

          await tx
            .insert(branchInventory)
            .values({
              branchId: input.branchId,
              ingredientId: received.ingredient_id,
              qtyOnHand: qtyText,
              reorderLevel: '0',
            })
            .onConflictDoUpdate({
              target: [branchInventory.branchId, branchInventory.ingredientId],
              set: {
                qtyOnHand: sql`${branchInventory.qtyOnHand} + ${qtyText}::numeric`,
                updatedAt: new Date(),
              },
            });
        }

        const [updated] = await tx
          .update(purchaseOrders)
          .set({ status: 'received', receivedAt: new Date() })
          .where(eq(purchaseOrders.id, po.id))
          .returning({ id: purchaseOrders.id, status: purchaseOrders.status });
        if (!updated) throw new Error('purchase order update returned no row');

        await this.outbox.appendDrizzle(tx, {
          aggregateType: 'purchase_order',
          aggregateId: updated.id,
          eventType: 'po.received',
          branchId: input.branchId,
          payload: {
            po_id: updated.id,
            items: input.dto.items.map((item) => ({
              ingredient_id: item.ingredient_id,
              qty: new Decimal(item.qty_received).toFixed(3),
            })),
          },
        });

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: 'purchase_order.received',
          entity: 'purchase_orders',
          entityId: updated.id,
          after: { lines: input.dto.items.length },
        });

        return { id: updated.id, status: updated.status };
      },
    );
  }
}
