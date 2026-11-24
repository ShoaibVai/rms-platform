import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Order, OrderItem, OrderItemModifier, Prisma } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
import type {
  OrderChannel,
  OrderDetail,
  OrderSummary,
  OrderTimelineEntry,
  PrepStation,
} from '@rms/shared-types';
import { money } from '../platform/money.js';
import { conflict, forbidden, notFound } from '../platform/problems.js';
import { businessDate, businessDateAsDate } from '../platform/time.js';
import { TenantService } from '../platform/tenant.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FloorService } from '../floor/floor.service.js';
import { MenuService } from '../menu/menu.service.js';
import { TenancyService } from '../tenancy/tenancy.service.js';
import type { ResolvedOrderLine } from '../menu/menu.service.js';
import { OutboxService, eventCursor } from '../events/outbox.service.js';
import type { CreateOrderDto, OrderLineDto } from './dto/order.dto.js';

const ACTIVE_STATUSES = ['placed', 'fired', 'partially_ready', 'ready', 'served', 'unpaid'];

type OrderRow = Order & {
  items: Array<OrderItem & { modifiers: OrderItemModifier[]; menuItem?: { prepMinutes: number } }>;
  table: { id: string; label: string } | null;
  events?: Array<{
    eventType: string;
    actorType: string;
    occurredAt: Date;
    payload: Prisma.JsonValue;
  }>;
};

const orderInclude = {
  items: {
    orderBy: { lineNo: 'asc' as const },
    include: { modifiers: true, menuItem: { select: { prepMinutes: true } } },
  },
  table: { select: { id: true, label: true } },
} satisfies Prisma.OrderInclude;

const orderDetailInclude = {
  ...orderInclude,
  events: { orderBy: { id: 'asc' as const }, take: 100 },
} satisfies Prisma.OrderInclude;

interface Totals {
  subtotal: PrismaNs.Decimal;
  tax: PrismaNs.Decimal;
  service: PrismaNs.Decimal;
  discount: PrismaNs.Decimal;
  total: PrismaNs.Decimal;
}

export function roundMoney(value: PrismaNs.Decimal): PrismaNs.Decimal {
  return value.toDecimalPlaces(2, PrismaNs.Decimal.ROUND_HALF_UP);
}

function computeTotalsFromResolved(
  lines: ResolvedOrderLine[],
  taxRate: PrismaNs.Decimal,
  serviceRate: PrismaNs.Decimal,
): Totals {
  const subtotal = roundMoney(
    lines.reduce((total, line) => total.add(line.unitPrice.mul(line.qty)), new PrismaNs.Decimal(0)),
  );
  const tax = roundMoney(subtotal.mul(taxRate).div(100));
  const service = roundMoney(subtotal.mul(serviceRate).div(100));
  const discount = new PrismaNs.Decimal(0);
  return {
    subtotal,
    tax,
    service,
    discount,
    total: roundMoney(subtotal.add(tax).add(service).sub(discount)),
  };
}

export function computeTotalsFromRows(
  items: Array<{ unitPriceSnapshot: PrismaNs.Decimal; qty: number }>,
  taxRate: PrismaNs.Decimal,
  serviceRate: PrismaNs.Decimal,
): Totals {
  const subtotal = roundMoney(
    items.reduce(
      (total, item) => total.add(new PrismaNs.Decimal(item.unitPriceSnapshot).mul(item.qty)),
      new PrismaNs.Decimal(0),
    ),
  );
  const tax = roundMoney(subtotal.mul(taxRate).div(100));
  const service = roundMoney(subtotal.mul(serviceRate).div(100));
  return {
    subtotal,
    tax,
    service,
    discount: new PrismaNs.Decimal(0),
    total: roundMoney(subtotal.add(tax).add(service)),
  };
}

function estimatePrep(row: OrderRow): number | null {
  const minutes = row.items.map((item) => item.menuItem?.prepMinutes ?? 0);
  return minutes.length === 0 ? null : Math.max(...minutes);
}

/**
 * Ordering bounded context (ADR-001, CUS-03, OPS-01).
 *
 * The order, its line snapshots, the floor delta and the outbox event commit in one
 * transaction. Money is Decimal internally and string on the wire; line snapshots are
 * immutable once written.
 */
@Injectable()
export class OrderingService {
  constructor(
    private readonly tenant: TenantService,
    private readonly menu: MenuService,
    private readonly floor: FloorService,
    private readonly tenancy: TenancyService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Guest
  // -------------------------------------------------------------------------

  async createGuestOrder(input: {
    orgId: string;
    branchId: string;
    guestSessionId: string;
    tableId: string | null;
    dto: CreateOrderDto;
    /** `voice` is used by /i/cart/checkout (ADR-005); guest QR uses `qr`. */
    channel?: 'qr' | 'voice';
  }): Promise<{ order: OrderSummary; order_events_cursor: number }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const branch = await this.tenancy.orderContext(tx, input.orgId, input.branchId);

        const lines = await this.menu.resolveForOrder(
          tx,
          input.orgId,
          input.branchId,
          this.toLineInputs(input.dto.items),
        );

        const order = await this.persistOrder(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          tableId: input.tableId,
          guestSessionId: input.guestSessionId,
          serverStaffId: null,
          channel: input.channel ?? 'qr',
          actorType: input.channel === 'voice' ? 'voice_agent' : 'guest',
          actorId: input.guestSessionId,
          lines,
          allergyFlags: input.dto.allergy_flags ?? [],
          branch,
        });

        if (input.tableId) {
          await this.floor.markOccupied(tx, {
            branchId: input.branchId,
            tableId: input.tableId,
            orderId: order.row.id,
          });
        }

        const cursor = await this.outbox.append(tx, {
          aggregateType: 'order',
          aggregateId: order.row.id,
          eventType: 'order.placed',
          branchId: input.branchId,
          payload: this.placedPayload(order.row),
        });

        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: null,
          actorRole: 'guest',
          action: 'order.placed',
          entity: 'orders',
          entityId: order.row.id,
          after: { order_no: order.row.orderNo, total: money(order.row.total) },
        });

        return { order: this.toSummary(order.row), order_events_cursor: eventCursor(cursor) };
      },
    );
  }

  async getGuestOrder(
    orderId: string,
    guestSessionId: string,
    orgId: string,
    branchId: string,
  ): Promise<OrderDetail> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const row = await tx.order.findFirst({
        where: { id: orderId, guestSessionId },
        include: orderDetailInclude,
      });
      if (!row) throw notFound('Order not found');

      const latest = await tx.outboxEvent.findFirst({
        where: { aggregateType: 'order', aggregateId: orderId },
        orderBy: { id: 'desc' },
        select: { id: true },
      });

      return {
        ...this.toDetail(row as OrderRow),
        order_events_cursor: latest ? Number(latest.id) : 0,
      };
    });
  }

  async addGuestItems(input: {
    orgId: string;
    branchId: string;
    guestSessionId: string;
    orderId: string;
    dto: CreateOrderDto;
  }): Promise<{ order: OrderSummary; order_events_cursor: number }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const order = await tx.order.findFirst({
          where: { id: input.orderId, guestSessionId: input.guestSessionId },
          include: orderInclude,
        });
        if (!order) throw notFound('Order not found');
        if (!ACTIVE_STATUSES.includes(order.status)) {
          throw conflict(
            'order-closed',
            'Order is closed',
            'Items cannot be added to a closed order.',
          );
        }

        const branch = await this.tenancy.orderContext(tx, input.orgId, input.branchId);
        const lines = await this.menu.resolveForOrder(
          tx,
          input.orgId,
          input.branchId,
          this.toLineInputs(input.dto.items),
        );

        const firstLineNo = order.items.reduce((max, item) => Math.max(max, item.lineNo), 0) + 1;
        const fired = order.firedAt !== null;

        const created = await Promise.all(
          lines.map((line, index) =>
            tx.orderItem.create({
              data: {
                orderId: order.id,
                menuItemId: line.menuItemId,
                lineNo: firstLineNo + index,
                nameSnapshot: line.nameSnapshot,
                unitPriceSnapshot: line.unitPrice,
                qty: line.qty,
                status: fired ? 'fired' : 'pending',
                station: line.station,
                notes: line.notes,
                allergyCallout: this.allergyCallout(input.dto.allergy_flags),
                modifiers: {
                  create: line.modifiers.map((modifier) => ({
                    modifierId: modifier.id,
                    nameSnapshot: modifier.name,
                    priceDeltaSnapshot: modifier.priceDelta,
                  })),
                },
              },
            }),
          ),
        );

        const totals = computeTotalsFromRows(
          [...order.items, ...created],
          branch.taxRate,
          branch.serviceChargeRate,
        );
        const updated = await tx.order.update({
          where: { id: order.id },
          data: {
            subtotal: totals.subtotal,
            taxAmount: totals.tax,
            serviceCharge: totals.service,
            total: totals.total,
            ...(fired ? { status: 'fired' as const } : {}),
          },
          include: orderInclude,
        });

        let cursor = BigInt(0);
        if (fired) {
          for (const line of created) {
            cursor = await this.outbox.append(tx, {
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'order.item_added',
              branchId: input.branchId,
              payload: {
                order_id: order.id,
                line: {
                  line_id: line.id,
                  menu_item_id: line.menuItemId,
                  name: line.nameSnapshot,
                  qty: line.qty,
                  station: line.station,
                  status: line.status,
                },
              },
            });
          }
        }

        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorRole: 'guest',
          action: 'order.items_added',
          entity: 'orders',
          entityId: order.id,
          after: { line_ids: created.map((line) => line.id) },
        });

        return { order: this.toSummary(updated), order_events_cursor: eventCursor(cursor) };
      },
    );
  }

  async removeGuestLine(input: {
    orgId: string;
    branchId: string;
    guestSessionId: string;
    orderId: string;
    lineId: string;
  }): Promise<OrderSummary> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const order = await tx.order.findFirst({
          where: { id: input.orderId, guestSessionId: input.guestSessionId },
          include: orderInclude,
        });
        if (!order) throw notFound('Order not found');
        const line = order.items.find((item) => item.id === input.lineId);
        if (!line) throw notFound('Order line not found');
        if (line.status !== 'pending') {
          throw conflict(
            'line-not-removable',
            'Line cannot be removed',
            'Only pending lines can be removed by the guest.',
          );
        }

        await tx.orderItem.delete({ where: { id: line.id } });
        const remaining = order.items.filter((item) => item.id !== line.id);

        const branch = await this.tenancy.orderContext(tx, input.orgId, input.branchId);
        const totals = computeTotalsFromRows(remaining, branch.taxRate, branch.serviceChargeRate);
        const updated = await tx.order.update({
          where: { id: order.id },
          data: {
            subtotal: totals.subtotal,
            taxAmount: totals.tax,
            serviceCharge: totals.service,
            total: totals.total,
          },
          include: orderInclude,
        });

        return this.toSummary(updated);
      },
    );
  }

  async requestHumanHelp(input: {
    orgId: string;
    branchId: string;
    tableId: string;
    guestSessionId: string;
    reason: string | null;
  }): Promise<{ request_id: string; status: string; requested_at: string }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const order = await tx.order.findFirst({
          where: { guestSessionId: input.guestSessionId, status: { in: ACTIVE_STATUSES } },
          select: { id: true },
          orderBy: { createdAt: 'desc' },
        });

        const request = await this.createHumanHelpInTx(tx, {
          branchId: input.branchId,
          tableId: input.tableId,
          orderId: order?.id ?? null,
          reason: input.reason,
        });

        return {
          request_id: request.id,
          status: 'requested',
          requested_at: request.requestedAt.toISOString(),
        };
      },
    );
  }

  /** Shared by guest, voice (/i) and cash-collection flows inside their transaction. */
  async createHumanHelpInTx(
    tx: Prisma.TransactionClient,
    input: { branchId: string; tableId: string; orderId: string | null; reason: string | null },
  ): Promise<{ id: string; requestedAt: Date; tableLabel: string }> {
    const table = await this.floor.tableLabel(tx, input.branchId, input.tableId);
    if (!table) throw notFound('Table not found');

    const request = await tx.humanHelpRequest.create({
      data: {
        branchId: input.branchId,
        tableId: table.id,
        orderId: input.orderId,
        reason: input.reason,
      },
      select: { id: true, requestedAt: true },
    });

    await this.outbox.append(tx, {
      aggregateType: 'human_help',
      aggregateId: request.id,
      eventType: 'human_help.requested',
      branchId: input.branchId,
      payload: {
        request_id: request.id,
        table_id: table.id,
        table_label: table.label,
        reason: input.reason,
        requested_at: request.requestedAt.toISOString(),
      },
    });

    return { id: request.id, requestedAt: request.requestedAt, tableLabel: table.label };
  }

  // -------------------------------------------------------------------------
  // Staff
  // -------------------------------------------------------------------------

  async createStaffOrder(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKeys: string[];
    dto: { table_id: string; channel: 'waiter'; items: OrderLineDto[]; allergy_flags?: string[] };
  }): Promise<{ order: OrderSummary; order_events_cursor: number }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const table = await tx.restaurantTable.findFirst({
          where: { id: input.dto.table_id },
          select: { id: true, label: true, branchId: true },
        });
        if (!table) throw notFound('Table not found');

        const branch = await this.tenancy.orderContext(tx, input.orgId, table.branchId);
        const lines = await this.menu.resolveForOrder(
          tx,
          input.orgId,
          table.branchId,
          this.toLineInputs(input.dto.items),
        );

        const order = await this.persistOrder(tx, {
          orgId: input.orgId,
          branchId: table.branchId,
          tableId: table.id,
          guestSessionId: null,
          serverStaffId: input.staffId,
          channel: 'waiter',
          actorType: 'staff',
          actorId: input.staffId,
          lines,
          allergyFlags: input.dto.allergy_flags ?? [],
          branch,
        });

        await this.floor.markOccupied(tx, {
          branchId: table.branchId,
          tableId: table.id,
          orderId: order.row.id,
        });

        const cursor = await this.outbox.append(tx, {
          aggregateType: 'order',
          aggregateId: order.row.id,
          eventType: 'order.placed',
          branchId: table.branchId,
          payload: this.placedPayload(order.row),
        });

        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: table.branchId,
          actorId: input.staffId,
          actorRole: input.roleKeys[0] ?? null,
          action: 'order.placed',
          entity: 'orders',
          entityId: order.row.id,
          after: { order_no: order.row.orderNo, total: money(order.row.total) },
        });

        return { order: this.toSummary(order.row), order_events_cursor: eventCursor(cursor) };
      },
    );
  }

  /** OPS-01: fire all pending lines; idempotent on replay. */
  async fireOrder(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    orderId: string;
  }): Promise<{
    order_id: string;
    fired_at: string;
    lines: Array<{ line_id: string; station: PrepStation }>;
  }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const order = await tx.order.findFirst({
          where: { id: input.orderId },
          include: { items: { orderBy: { lineNo: 'asc' } } },
        });
        if (!order) throw notFound('Order not found');

        if (order.firedAt) {
          return {
            order_id: order.id,
            fired_at: order.firedAt.toISOString(),
            lines: order.items.map((item) => ({
              line_id: item.id,
              station: item.station as PrepStation,
            })),
          };
        }

        const pending = order.items.filter((item) => item.status === 'pending');
        if (pending.length === 0) {
          throw conflict('nothing-to-fire', 'Nothing to fire', 'This order has no pending lines.');
        }

        const firedAt = new Date();
        await tx.orderItem.updateMany({
          where: { orderId: order.id, status: 'pending' },
          data: { status: 'fired' },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { status: 'fired', firedAt },
        });

        await this.outbox.append(tx, {
          aggregateType: 'order',
          aggregateId: order.id,
          eventType: 'order.fired',
          branchId: order.branchId,
          payload: {
            order_id: order.id,
            fired_at: firedAt.toISOString(),
            lines: pending.map((item) => ({
              line_id: item.id,
              station: item.station as PrepStation,
            })),
          },
        });

        await tx.orderEvent.create({
          data: {
            orderId: order.id,
            eventType: 'fired',
            actorType: 'staff',
            actorId: input.staffId,
            payload: { line_ids: pending.map((item) => item.id) },
          },
        });

        return {
          order_id: order.id,
          fired_at: firedAt.toISOString(),
          lines: pending.map((item) => ({
            line_id: item.id,
            station: item.station as PrepStation,
          })),
        };
      },
    );
  }

  /**
   * OPS-04: void/comp. Staff with `orders.void` act immediately; otherwise the request
   * is parked in the manager approval inbox.
   */
  async voidLine(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKeys: string[];
    permissions: Set<string>;
    orderId: string;
    lineId: string;
    reason: string;
    action: 'void' | 'comp';
  }): Promise<{
    line_id: string;
    status: 'voided' | 'pending_approval';
    approval_id: string | null;
  }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const order = await tx.order.findFirst({
          where: { id: input.orderId },
          include: { items: true },
        });
        if (!order) throw notFound('Order not found');
        const line = order.items.find((item) => item.id === input.lineId);
        if (!line) throw notFound('Order line not found');
        if (line.status === 'voided') {
          return { line_id: line.id, status: 'voided' as const, approval_id: null };
        }

        const canVoidAny = input.permissions.has('orders.void');
        const canVoidOwnPending =
          input.permissions.has('orders.void.own') && line.status === 'pending';

        if (!canVoidAny && !canVoidOwnPending) {
          const approval = await tx.managerApproval.create({
            data: {
              branchId: order.branchId,
              orderId: order.id,
              requestedBy: input.staffId,
              action: input.action === 'comp' ? 'comp_item' : 'void_item',
              payload: { line_id: line.id, reason: input.reason },
            },
            select: { id: true },
          });
          return {
            line_id: line.id,
            status: 'pending_approval' as const,
            approval_id: approval.id,
          };
        }

        await this.applyVoid(tx, {
          order,
          lineId: line.id,
          reason: input.reason,
          approvedBy: input.staffId,
          staffId: input.staffId,
          roleKey: input.roleKeys[0] ?? null,
          orgId: input.orgId,
        });

        return { line_id: line.id, status: 'voided' as const, approval_id: null };
      },
    );
  }

  async listApprovals(input: {
    orgId: string;
    branchIds: string[];
  }): Promise<Array<Record<string, unknown>>> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const rows = await tx.managerApproval.findMany({
          where: { status: 'pending', branchId: { in: input.branchIds } },
          orderBy: { createdAt: 'asc' },
          take: 100,
        });
        return rows.map((row) => ({
          id: row.id,
          branch_id: row.branchId,
          order_id: row.orderId,
          requested_by: row.requestedBy,
          approved_by: row.approvedBy,
          action: row.action,
          payload: row.payload,
          status: row.status,
          created_at: row.createdAt.toISOString(),
          decided_at: row.decidedAt?.toISOString() ?? null,
        }));
      },
    );
  }

  async decideApproval(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKeys: string[];
    approvalId: string;
    decision: 'approve' | 'reject';
    note?: string;
  }): Promise<Record<string, unknown>> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const approval = await tx.managerApproval.findFirst({
          where: { id: input.approvalId, branchId: { in: input.branchIds } },
        });
        if (!approval) throw notFound('Approval not found');
        if (approval.status !== 'pending') {
          throw conflict(
            'approval-decided',
            'Approval already decided',
            'This request is no longer pending.',
          );
        }

        if (input.decision === 'approve') {
          const payload = approval.payload as { line_id?: unknown; reason?: unknown };
          if (approval.action === 'void_item' || approval.action === 'comp_item') {
            const order = await tx.order.findFirst({
              where: { id: approval.orderId },
              include: { items: true },
            });
            if (!order) throw notFound('Order not found');
            const lineId = typeof payload.line_id === 'string' ? payload.line_id : null;
            if (!lineId)
              throw conflict('approval-invalid', 'Approval payload is invalid', 'Missing line_id.');

            await this.applyVoid(tx, {
              order,
              lineId,
              reason: typeof payload.reason === 'string' ? payload.reason : approval.action,
              approvedBy: input.staffId,
              staffId: input.staffId,
              roleKey: input.roleKeys[0] ?? null,
              orgId: input.orgId,
            });
          }
        }

        const decided = await tx.managerApproval.update({
          where: { id: approval.id },
          data: {
            status: input.decision === 'approve' ? 'approved' : 'rejected',
            approvedBy: input.staffId,
            decidedAt: new Date(),
          },
        });

        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: approval.branchId,
          actorId: input.staffId,
          actorRole: input.roleKeys[0] ?? null,
          action: `approval.${input.decision}`,
          entity: 'manager_approvals',
          entityId: approval.id,
          after: { status: decided.status, note: input.note ?? null },
        });

        return {
          id: decided.id,
          status: decided.status,
          approved_by: decided.approvedBy,
          decided_at: decided.decidedAt?.toISOString() ?? null,
        };
      },
    );
  }

  // -------------------------------------------------------------------------
  // KDS facade (called by the kds module inside its transaction)
  // -------------------------------------------------------------------------

  async loadOrderForKds(tx: Prisma.TransactionClient, orderId: string): Promise<OrderRow | null> {
    const row = await tx.order.findFirst({ where: { id: orderId }, include: orderInclude });
    return (row as OrderRow | null) ?? null;
  }

  /**
   * KDS facade: active tickets are an ordering projection, so `kds` never queries
   * `orders`/`order_items` itself.
   */
  async listKdsOrders(
    tx: Prisma.TransactionClient,
    branchIds: string[],
    station?: string,
  ): Promise<
    Array<{
      id: string;
      orderNo: string;
      tableLabel: string | null;
      channel: string;
      firedAt: Date | null;
      allergyFlags: string[];
      items: Array<{
        id: string;
        nameSnapshot: string;
        qty: number;
        station: string;
        notes: string | null;
        allergyCallout: string | null;
        status: string;
      }>;
    }>
  > {
    const orders = await tx.order.findMany({
      where: {
        branchId: { in: branchIds },
        status: { in: ['placed', 'fired', 'partially_ready', 'ready'] },
        items: { some: { status: { in: ['pending', 'fired', 'preparing', 'ready'] } } },
      },
      include: {
        table: { select: { label: true } },
        items: {
          where: {
            status: { in: ['pending', 'fired', 'preparing', 'ready'] },
            ...(station ? { station } : {}),
          },
          orderBy: { lineNo: 'asc' },
        },
      },
      orderBy: [{ firedAt: 'asc' }, { placedAt: 'asc' }],
      take: 100,
    });

    return orders
      .filter((order) => order.items.length > 0)
      .map((order) => ({
        id: order.id,
        orderNo: order.orderNo,
        tableLabel: order.table?.label ?? null,
        channel: order.channel,
        firedAt: order.firedAt,
        allergyFlags: order.allergyFlags,
        items: order.items.map((item) => ({
          id: item.id,
          nameSnapshot: item.nameSnapshot,
          qty: item.qty,
          station: item.station,
          notes: item.notes,
          allergyCallout: item.allergyCallout,
          status: item.status,
        })),
      }));
  }

  /** Payments facade: an order a guest session owns, for pay/split/tip/receipt. */
  async getGuestOrderForPayment(
    tx: Prisma.TransactionClient,
    orderId: string,
    guestSessionId: string,
  ): Promise<{
    id: string;
    branchId: string;
    tableId: string | null;
    orderNo: string;
    total: PrismaNs.Decimal;
    currency: string;
    status: string;
  } | null> {
    return tx.order.findFirst({
      where: { id: orderId, guestSessionId },
      select: {
        id: true,
        branchId: true,
        tableId: true,
        orderNo: true,
        total: true,
        currency: true,
        status: true,
      },
    });
  }

  async getOrderForSettlement(
    tx: Prisma.TransactionClient,
    orderId: string,
  ): Promise<{
    id: string;
    branchId: string;
    tableId: string | null;
    total: PrismaNs.Decimal;
    status: string;
  } | null> {
    return tx.order.findFirst({
      where: { id: orderId },
      select: { id: true, branchId: true, tableId: true, total: true, status: true },
    });
  }

  /** Receipt header for the guest surface (payments render, ordering owns the row). */
  async getOrderReceiptHeader(
    tx: Prisma.TransactionClient,
    orderId: string,
    guestSessionId: string,
  ): Promise<{
    id: string;
    orderNo: string;
    subtotal: PrismaNs.Decimal;
    taxAmount: PrismaNs.Decimal;
    serviceCharge: PrismaNs.Decimal;
    discountAmount: PrismaNs.Decimal;
    total: PrismaNs.Decimal;
  } | null> {
    return tx.order.findFirst({
      where: { id: orderId, guestSessionId },
      select: {
        id: true,
        orderNo: true,
        subtotal: true,
        taxAmount: true,
        serviceCharge: true,
        discountAmount: true,
        total: true,
      },
    });
  }

  /**
   * Called by payments once the captured total covers the bill. Ordering owns the
   * order row, the `order.closed` event and the floor transition (ADR-001).
   */
  async closeOrderInTx(
    tx: Prisma.TransactionClient,
    input: {
      orgId: string;
      orderId: string;
      capturedTotal: PrismaNs.Decimal;
      paymentIds: string[];
      actorId?: string | null;
    },
  ): Promise<boolean> {
    const order = await tx.order.findFirst({ where: { id: input.orderId } });
    if (!order) return false;
    if (order.status === 'closed') return true;
    if (input.capturedTotal.lt(order.total)) return false;

    await tx.order.update({
      where: { id: order.id },
      data: { status: 'closed', closedAt: new Date() },
    });

    await this.outbox.append(tx, {
      aggregateType: 'order',
      aggregateId: order.id,
      eventType: 'order.closed',
      branchId: order.branchId,
      payload: {
        order_id: order.id,
        totals: {
          subtotal: money(order.subtotal),
          tax: money(order.taxAmount),
          total: money(order.total),
        },
        payment_ids: input.paymentIds,
      },
    });

    if (order.tableId) {
      await this.floor.markDirty(tx, { branchId: order.branchId, tableId: order.tableId });
    }

    await this.audit.record(tx, {
      orgId: input.orgId,
      branchId: order.branchId,
      actorId: input.actorId ?? null,
      actorRole: 'system',
      action: 'order.closed',
      entity: 'orders',
      entityId: order.id,
      after: { total: money(order.total) },
    });

    return true;
  }

  /** KDS recall (UI-25) — re-fires lines, owned here because it writes order state. */
  async recallLinesInTx(
    tx: Prisma.TransactionClient,
    input: {
      orgId: string;
      orderId: string;
      lineIds: string[];
      staffId: string;
      roleKey: string | null;
    },
  ): Promise<{ order_id: string; lines: Array<{ line_id: string; station: PrepStation }> }> {
    const order = await tx.order.findFirst({
      where: { id: input.orderId },
      include: { items: true },
    });
    if (!order) throw notFound('Order not found');

    const lines = order.items.filter(
      (item) => input.lineIds.includes(item.id) && item.status !== 'voided',
    );
    if (lines.length === 0) {
      throw conflict('nothing-to-recall', 'Nothing to recall', 'No matching live lines.');
    }

    await tx.orderItem.updateMany({
      where: { id: { in: lines.map((line) => line.id) } },
      data: { status: 'fired' },
    });
    await tx.order.update({ where: { id: order.id }, data: { status: 'fired' } });

    await this.outbox.append(tx, {
      aggregateType: 'order',
      aggregateId: order.id,
      eventType: 'order.fired',
      branchId: order.branchId,
      payload: {
        order_id: order.id,
        fired_at: new Date().toISOString(),
        lines: lines.map((line) => ({
          line_id: line.id,
          station: line.station as PrepStation,
        })),
      },
    });

    await this.audit.record(tx, {
      orgId: input.orgId,
      branchId: order.branchId,
      actorId: input.staffId,
      actorRole: input.roleKey,
      action: 'kds.recall',
      entity: 'orders',
      entityId: order.id,
      after: { line_ids: lines.map((line) => line.id) },
    });

    return {
      order_id: order.id,
      lines: lines.map((line) => ({ line_id: line.id, station: line.station as PrepStation })),
    };
  }

  /** KDS facade: a ticket line resolves to its order here, not in the kds module. */
  async bumpLineByLineIdInTx(
    tx: Prisma.TransactionClient,
    input: { orgId: string; lineId: string; staffId: string; roleKey: string | null },
  ): Promise<{ line_id: string; order_id: string; status: 'ready'; order_ready: boolean }> {
    const line = await tx.orderItem.findFirst({
      where: { id: input.lineId },
      select: { orderId: true },
    });
    if (!line) throw notFound('Order line not found');
    return this.bumpLineInTx(tx, {
      orgId: input.orgId,
      orderId: line.orderId,
      lineId: input.lineId,
      staffId: input.staffId,
      roleKey: input.roleKey,
    });
  }

  /**
   * KDS bump (OPS-02, UI-21). Idempotent: bumping a ready line returns the same
   * result without emitting a second event. The last ready line flips the order to
   * `ready` and writes `order.ready` in the same transaction.
   */
  async bumpLineInTx(
    tx: Prisma.TransactionClient,
    input: {
      orgId: string;
      orderId: string;
      lineId: string;
      staffId: string;
      roleKey: string | null;
    },
  ): Promise<{ line_id: string; order_id: string; status: 'ready'; order_ready: boolean }> {
    const order = await tx.order.findFirst({
      where: { id: input.orderId },
      include: { items: { orderBy: { lineNo: 'asc' } } },
    });
    if (!order) throw notFound('Order not found');

    const line = order.items.find((item) => item.id === input.lineId);
    if (!line) throw notFound('Order line not found');
    if (line.status === 'voided') {
      throw conflict('line-voided', 'Line is void', 'A voided line cannot be bumped.');
    }

    if (line.status !== 'ready') {
      await tx.orderItem.update({ where: { id: line.id }, data: { status: 'ready' } });

      await this.outbox.append(tx, {
        aggregateType: 'order',
        aggregateId: order.id,
        eventType: 'order.line_bumped',
        branchId: order.branchId,
        payload: {
          order_id: order.id,
          line_id: line.id,
          station: line.station as PrepStation,
        },
      });

      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          eventType: 'line_bumped',
          actorType: 'staff',
          actorId: input.staffId,
          payload: { line_id: line.id, station: line.station },
        },
      });

      await this.audit.record(tx, {
        orgId: input.orgId,
        branchId: order.branchId,
        actorId: input.staffId,
        actorRole: input.roleKey,
        action: 'kds.line_bumped',
        entity: 'order_items',
        entityId: line.id,
        after: { status: 'ready' },
      });
    }

    const live = order.items.filter((item) => item.status !== 'voided');
    const allReady = live.every((item) => item.id === line.id || item.status === 'ready');
    const orderReady = allReady && live.length > 0;

    if (orderReady && order.status !== 'ready') {
      await tx.order.update({ where: { id: order.id }, data: { status: 'ready' } });
      await this.outbox.append(tx, {
        aggregateType: 'order',
        aggregateId: order.id,
        eventType: 'order.ready',
        branchId: order.branchId,
        payload: { order_id: order.id },
      });
      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          eventType: 'ready',
          actorType: 'system',
          payload: {},
        },
      });
    } else if (!orderReady) {
      const anyReady = live.some((item) => item.id === line.id || item.status === 'ready');
      if (anyReady && order.status !== 'partially_ready') {
        await tx.order.update({ where: { id: order.id }, data: { status: 'partially_ready' } });
      }
    }

    return { line_id: line.id, order_id: order.id, status: 'ready', order_ready: orderReady };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async persistOrder(
    tx: Prisma.TransactionClient,
    input: {
      orgId: string;
      branchId: string;
      tableId: string | null;
      guestSessionId: string | null;
      serverStaffId: string | null;
      channel: OrderChannel;
      actorType: 'guest' | 'staff' | 'voice_agent';
      actorId: string;
      lines: ResolvedOrderLine[];
      allergyFlags: string[];
      branch: {
        code: string;
        taxRate: PrismaNs.Decimal;
        serviceChargeRate: PrismaNs.Decimal;
        currency: string;
        timezone: string;
      };
    },
  ): Promise<{ row: OrderRow }> {
    const orderId = randomUUID();
    // ADR-008: the sequence resets on the branch's local day; persist that day.
    const day = businessDate(input.branch.timezone);
    const orderNo = await this.nextOrderNo(
      tx,
      input.branchId,
      input.tableId,
      input.branch.code,
      day,
    );
    const totals = computeTotalsFromResolved(
      input.lines,
      input.branch.taxRate,
      input.branch.serviceChargeRate,
    );
    const allergyCallout = this.allergyCallout(input.allergyFlags);
    const placedAt = new Date();

    const row = await tx.order.create({
      data: {
        id: orderId,
        branchId: input.branchId,
        tableId: input.tableId,
        guestSessionId: input.guestSessionId,
        serverStaffId: input.serverStaffId,
        orderNo,
        businessDate: businessDateAsDate(day),
        channel: input.channel,
        status: 'placed',
        subtotal: totals.subtotal,
        taxAmount: totals.tax,
        serviceCharge: totals.service,
        discountAmount: totals.discount,
        total: totals.total,
        currency: input.branch.currency,
        allergyFlags: input.allergyFlags,
        placedAt,
        items: {
          create: input.lines.map((line, index) => ({
            id: randomUUID(),
            menuItemId: line.menuItemId,
            lineNo: index + 1,
            nameSnapshot: line.nameSnapshot,
            unitPriceSnapshot: line.unitPrice,
            qty: line.qty,
            status: 'pending',
            station: line.station,
            notes: line.notes,
            allergyCallout,
            modifiers: {
              create: line.modifiers.map((modifier) => ({
                modifierId: modifier.id,
                nameSnapshot: modifier.name,
                priceDeltaSnapshot: modifier.priceDelta,
              })),
            },
          })),
        },
      },
      include: orderInclude,
    });

    await tx.orderEvent.create({
      data: {
        orderId,
        eventType: 'placed',
        actorType: input.actorType,
        actorId: input.actorId,
        payload: { channel: input.channel },
      },
    });

    return { row: row as OrderRow };
  }

  private async applyVoid(
    tx: Prisma.TransactionClient,
    input: {
      order: Order & { items: OrderItem[] };
      lineId: string;
      reason: string;
      approvedBy: string | null;
      staffId: string;
      roleKey: string | null;
      orgId: string;
    },
  ): Promise<void> {
    const line = input.order.items.find((item) => item.id === input.lineId);
    if (!line || line.status === 'voided') return;

    await tx.orderItem.update({
      where: { id: line.id },
      data: { status: 'voided', voidReason: input.reason },
    });

    const rows = await tx.orderItem.findMany({
      where: { orderId: input.order.id },
      select: { unitPriceSnapshot: true, qty: true, status: true },
    });
    const live = rows.filter((row) => row.status !== 'voided');
    const branch = await this.tenancy.orderContext(tx, input.orgId, input.order.branchId);
    const totals = computeTotalsFromRows(live, branch.taxRate, branch.serviceChargeRate);
    await tx.order.update({
      where: { id: input.order.id },
      data: {
        subtotal: totals.subtotal,
        taxAmount: totals.tax,
        serviceCharge: totals.service,
        total: totals.total,
      },
    });

    await this.outbox.append(tx, {
      aggregateType: 'order',
      aggregateId: input.order.id,
      eventType: 'order.item_voided',
      branchId: input.order.branchId,
      payload: {
        order_id: input.order.id,
        line_id: line.id,
        reason: input.reason,
        approved_by: input.approvedBy,
      },
    });

    await tx.orderEvent.create({
      data: {
        orderId: input.order.id,
        eventType: 'voided',
        actorType: 'staff',
        actorId: input.staffId,
        payload: { line_id: line.id, reason: input.reason },
      },
    });

    await this.audit.record(tx, {
      orgId: input.orgId,
      branchId: input.order.branchId,
      actorId: input.staffId,
      actorRole: input.roleKey,
      action: 'order.line_voided',
      entity: 'order_items',
      entityId: line.id,
      before: { status: line.status },
      after: { status: 'voided', reason: input.reason },
    });
  }

  /**
   * Daily per-branch sequence (ADR-008). An advisory lock serialises concurrent
   * creates for the same branch, which keeps `order_no` gap-free without a
   * counter table. The caller supplies the branch-local business date, which is
   * both the reset boundary and part of the unique key.
   */
  private async nextOrderNo(
    tx: Prisma.TransactionClient,
    branchId: string,
    tableId: string | null,
    branchCode: string,
    day: string,
  ): Promise<string> {
    // Serialises concurrent creates for the same branch without a counter table.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${branchId}))`;

    const rows = await tx.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM orders
      WHERE branch_id = ${branchId}::uuid
        AND business_date = ${day}::date
    `;
    const sequence = (rows[0]?.count ?? 0) + 1;

    let prefix = branchCode.toUpperCase() || 'ORD';
    if (tableId) {
      const table = await this.floor.tableLabel(tx, branchId, tableId);
      prefix = table?.label ?? prefix;
    }

    return `${prefix}-${String(sequence).padStart(4, '0')}`;
  }

  private toLineInputs(items: OrderLineDto[]): Array<{
    menu_item_id: string;
    qty: number;
    modifier_ids: string[];
    notes?: string | null;
  }> {
    return items.map((item) => ({
      menu_item_id: item.menu_item_id,
      qty: item.qty,
      modifier_ids: item.modifier_ids ?? [],
      notes: item.notes ?? null,
    }));
  }

  private allergyCallout(flags: string[] | undefined): string | null {
    if (!flags || flags.length === 0) return null;
    return `ALLERGY: ${flags.join(', ').toUpperCase()}`;
  }

  private placedPayload(row: OrderRow): Record<string, unknown> {
    return {
      order_id: row.id,
      order_no: row.orderNo,
      table_id: row.tableId,
      channel: row.channel,
      items: row.items.map((item) => ({
        line_id: item.id,
        name: item.nameSnapshot,
        qty: item.qty,
        station: item.station as PrepStation,
        notes: item.notes,
        allergy_callout: item.allergyCallout,
        status: item.status,
      })),
      allergy_flags: row.allergyFlags,
      totals: {
        subtotal: money(row.subtotal),
        tax: money(row.taxAmount),
        total: money(row.total),
      },
    };
  }

  private toSummary(row: OrderRow): OrderSummary {
    return {
      id: row.id,
      order_no: row.orderNo,
      status: row.status as OrderSummary['status'],
      channel: row.channel as OrderChannel,
      estimated_prep_min: estimatePrep(row),
      total: money(row.total),
      currency: row.currency as OrderSummary['currency'],
      placed_at: row.placedAt?.toISOString() ?? null,
    };
  }

  private toDetail(row: OrderRow): OrderDetail {
    const timeline: OrderTimelineEntry[] = (row.events ?? []).map((event) => ({
      event_type: event.eventType,
      actor_type:
        event.actorType === 'guest' ||
        event.actorType === 'staff' ||
        event.actorType === 'voice_agent'
          ? event.actorType
          : 'system',
      occurred_at: event.occurredAt.toISOString(),
      payload:
        event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
          ? (event.payload as Record<string, unknown>)
          : {},
    }));

    return {
      ...this.toSummary(row),
      table: row.table ? { id: row.table.id, label: row.table.label } : null,
      items: row.items.map((item) => ({
        line_id: item.id,
        menu_item_id: item.menuItemId,
        name: item.nameSnapshot,
        qty: item.qty,
        unit_price: money(item.unitPriceSnapshot),
        status: item.status as OrderDetail['items'][number]['status'],
        station: item.station as PrepStation,
        notes: item.notes,
        allergy_callout: item.allergyCallout,
        modifiers: item.modifiers.map((modifier) => ({
          id: modifier.modifierId,
          name: modifier.nameSnapshot,
          price_delta: money(modifier.priceDeltaSnapshot),
        })),
      })),
      totals: {
        subtotal: money(row.subtotal),
        tax: money(row.taxAmount),
        service_charge: money(row.serviceCharge),
        discount: money(row.discountAmount),
        total: money(row.total),
      },
      allergy_flags: row.allergyFlags,
      timeline,
      order_events_cursor: 0,
    };
  }

  /** Used by the guest detail route to reject a session that does not own the order. */
  assertGuestOwnership(orderGuestSessionId: string | null, actorGuestSessionId: string): void {
    if (orderGuestSessionId !== actorGuestSessionId) {
      throw forbidden('Order belongs to another guest session');
    }
  }
}
