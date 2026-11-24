import { Injectable } from '@nestjs/common';
import { Prisma as PrismaNs } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { money } from '../platform/money.js';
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
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.supplier.findMany({ where: { orgId }, orderBy: { name: 'asc' } });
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
    return this.tenant.transactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const created = await tx.supplier.create({
        data: {
          orgId: input.orgId,
          name: input.dto.name,
          contact: {
            name: input.dto.contact_name ?? null,
            phone: input.dto.phone ?? null,
          },
        },
      });
      await this.audit.record(tx, {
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx.purchaseOrder.findMany({
        where: { branchId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: {
          supplier: { select: { name: true } },
          items: { include: { ingredient: { select: { name: true, unit: true } } } },
        },
      });
      return {
        purchase_orders: rows.map((row) => ({
          id: row.id,
          supplier_id: row.supplierId,
          supplier_name: row.supplier.name,
          status: row.status,
          total: money(row.total),
          created_at: row.createdAt.toISOString(),
          received_at: row.receivedAt?.toISOString() ?? null,
          items: row.items.map((item) => ({
            ingredient_id: item.ingredientId,
            name: item.ingredient.name,
            unit: item.ingredient.unit,
            qty_ordered: item.qtyOrdered.toFixed(3),
            qty_received: item.qtyReceived.toFixed(3),
            unit_cost: item.unitCost.toFixed(4),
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
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const supplier = await tx.supplier.findFirst({
          where: { id: input.dto.supplier_id, orgId: input.orgId },
        });
        if (!supplier) throw notFound('Supplier not found');

        const ingredientIds = input.dto.items.map((item) => item.ingredient_id);
        const ingredients = await tx.ingredient.findMany({
          where: { id: { in: ingredientIds }, orgId: input.orgId, isActive: true },
        });
        if (ingredients.length !== new Set(ingredientIds).size) {
          throw notFound('One or more ingredients not found');
        }

        const total = input.dto.items.reduce(
          (sum, item) => sum.add(new PrismaNs.Decimal(item.qty_ordered).mul(item.unit_cost)),
          new PrismaNs.Decimal(0),
        );
        const created = await tx.purchaseOrder.create({
          data: {
            branchId: input.branchId,
            supplierId: supplier.id,
            status: 'sent',
            total,
            items: {
              create: input.dto.items.map((item) => ({
                ingredientId: item.ingredient_id,
                qtyOrdered: new PrismaNs.Decimal(item.qty_ordered),
                unitCost: new PrismaNs.Decimal(item.unit_cost),
              })),
            },
          },
        });
        await this.audit.record(tx, {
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
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const po = await tx.purchaseOrder.findFirst({
          where: { id: input.poId, branchId: input.branchId },
          include: { items: true },
        });
        if (!po) throw notFound('Purchase order not found');
        if (po.status === 'received' || po.status === 'cancelled') {
          throw conflict('po-closed', 'Purchase order is closed', 'Nothing more to receive.');
        }

        const byIngredient = new Map(po.items.map((item) => [item.ingredientId, item]));
        for (const received of input.dto.items) {
          const line = byIngredient.get(received.ingredient_id);
          if (!line) throw notFound('Ingredient is not on this purchase order');
          const qty = new PrismaNs.Decimal(received.qty_received);
          if (qty.lte(0)) continue;

          await tx.purchaseOrderItem.update({
            where: { id: line.id },
            data: { qtyReceived: line.qtyReceived.add(qty) },
          });

          await tx.inventoryMovement.create({
            data: {
              branchId: input.branchId,
              ingredientId: received.ingredient_id,
              delta: qty,
              movementType: 'purchase',
              reference: { purchase_order_id: po.id },
              staffId: input.staffId,
            },
          });

          const current = await tx.branchInventory.findUnique({
            where: {
              branchId_ingredientId: {
                branchId: input.branchId,
                ingredientId: received.ingredient_id,
              },
            },
          });
          await tx.branchInventory.upsert({
            where: {
              branchId_ingredientId: {
                branchId: input.branchId,
                ingredientId: received.ingredient_id,
              },
            },
            create: {
              branchId: input.branchId,
              ingredientId: received.ingredient_id,
              qtyOnHand: qty,
              reorderLevel: new PrismaNs.Decimal(0),
            },
            update: { qtyOnHand: (current?.qtyOnHand ?? new PrismaNs.Decimal(0)).add(qty) },
          });
        }

        const updated = await tx.purchaseOrder.update({
          where: { id: po.id },
          data: { status: 'received', receivedAt: new Date() },
        });

        await this.outbox.append(tx, {
          aggregateType: 'purchase_order',
          aggregateId: updated.id,
          eventType: 'po.received',
          branchId: input.branchId,
          payload: {
            po_id: updated.id,
            items: input.dto.items.map((item) => ({
              ingredient_id: item.ingredient_id,
              qty: new PrismaNs.Decimal(item.qty_received).toFixed(3),
            })),
          },
        });

        await this.audit.record(tx, {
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
