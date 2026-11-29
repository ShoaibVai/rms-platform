import { randomUUID } from 'node:crypto';
import {
  and,
  asc,
  Decimal,
  desc,
  eq,
  humanHelpRequests,
  inArray,
  managerApprovals,
  menuItems,
  money,
  orderEvents,
  orderItemModifiers,
  orderItems,
  orders,
  outboxEvents,
  restaurantTables,
  sql,
} from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import type {
  OrderChannel,
  OrderDetail,
  OrderSummary,
  OrderTimelineEntry,
  PrepStation,
} from '@rms/shared-types';
import { conflict, forbidden, notFound } from '../platform/problems.js';
import { businessDate } from '../platform/time.js';
import type { TenantService } from '../platform/tenant.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { FloorService } from '../floor/floor.service.js';
import type { MenuService } from '../menu/menu.service.js';
import type { TenancyService } from '../tenancy/tenancy.service.js';
import type { ResolvedOrderLine } from '../menu/menu.service.js';
import type { OutboxService } from '../events/outbox.service.js';
import { eventCursor } from '../events/outbox.service.js';
import type { CreateOrderDto, OrderLineDto } from './dto/order.dto.js';

const ACTIVE_STATUSES = ['placed', 'fired', 'partially_ready', 'ready', 'served', 'unpaid'];

type OrderBaseRow = typeof orders.$inferSelect;
type OrderItemRow = typeof orderItems.$inferSelect;
type OrderItemModifierRow = typeof orderItemModifiers.$inferSelect;
type OrderEventRow = typeof orderEvents.$inferSelect;

type LoadedItem = OrderItemRow & {
  modifiers: OrderItemModifierRow[];
  menuItem: { prepMinutes: number } | null;
};

type OrderRow = OrderBaseRow & {
  items: LoadedItem[];
  table: { id: string; label: string } | null;
  events?: Array<Pick<OrderEventRow, 'eventType' | 'actorType' | 'occurredAt' | 'payload'>>;
};

interface Totals {
  subtotal: Decimal;
  tax: Decimal;
  service: Decimal;
  discount: Decimal;
  total: Decimal;
}

export function roundMoney(value: Decimal): Decimal {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

function computeTotalsFromResolved(
  lines: ResolvedOrderLine[],
  taxRate: Decimal,
  serviceRate: Decimal,
): Totals {
  const subtotal = roundMoney(
    lines.reduce((total, line) => total.add(line.unitPrice.mul(line.qty)), new Decimal(0)),
  );
  const tax = roundMoney(subtotal.mul(taxRate).div(100));
  const service = roundMoney(subtotal.mul(serviceRate).div(100));
  const discount = new Decimal(0);
  return {
    subtotal,
    tax,
    service,
    discount,
    total: roundMoney(subtotal.add(tax).add(service).sub(discount)),
  };
}

export function computeTotalsFromRows(
  items: Array<{ unitPriceSnapshot: string | Decimal; qty: number }>,
  taxRate: Decimal,
  serviceRate: Decimal,
): Totals {
  const subtotal = roundMoney(
    items.reduce(
      (total, item) => total.add(new Decimal(item.unitPriceSnapshot).mul(item.qty)),
      new Decimal(0),
    ),
  );
  const tax = roundMoney(subtotal.mul(taxRate).div(100));
  const service = roundMoney(subtotal.mul(serviceRate).div(100));
  return {
    subtotal,
    tax,
    service,
    discount: new Decimal(0),
    total: roundMoney(subtotal.add(tax).add(service)),
  };
}

function estimatePrep(row: OrderBaseRow & { items?: OrderRow['items'] }): number | null {
  const minutes = (row.items ?? []).map((item) => item.menuItem?.prepMinutes ?? 0);
  return minutes.length === 0 ? null : Math.max(...minutes);
}

/**
 * Ordering bounded context (ADR-001, CUS-03, OPS-01).
 *
 * The order, its line snapshots, the floor delta and the outbox event commit in one
 * transaction. Money is Decimal internally and string on the wire; line snapshots are
 * immutable once written. Every transaction is the Drizzle tenant surface (ADR-011).
 */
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      (tx) => this.createGuestOrderInTx(tx, input),
    );
  }

  /**
   * Same write, on a caller-owned transaction (ADR-013 checkout): the durable
   * cart validates `cart_version`, converts the draft and writes the order in one
   * transaction, so a stale submit cannot lose tapped items.
   */
  async createGuestOrderInTx(
    tx: Transaction,
    input: {
      orgId: string;
      branchId: string;
      guestSessionId: string;
      tableId: string | null;
      dto: CreateOrderDto;
      channel?: 'qr' | 'voice';
    },
  ): Promise<{ order: OrderSummary; order_events_cursor: number }> {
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

    const cursor = await this.outbox.appendDrizzle(tx, {
      aggregateType: 'order',
      aggregateId: order.row.id,
      eventType: 'order.placed',
      branchId: input.branchId,
      payload: this.placedPayload(order.row),
    });

    await this.audit.recordDrizzle(tx, {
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
  }

  async getGuestOrder(
    orderId: string,
    guestSessionId: string,
    orgId: string,
    branchId: string,
  ): Promise<OrderDetail> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [row] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.guestSessionId, guestSessionId)))
        .limit(1);
      if (!row) throw notFound('Order not found');
      const loaded = await this.hydrateOrder(tx, row, { events: true });

      const [latest] = await tx
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(and(eq(outboxEvents.aggregateType, 'order'), eq(outboxEvents.aggregateId, orderId)))
        .orderBy(desc(outboxEvents.id))
        .limit(1);

      return {
        ...this.toDetail(loaded),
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [orderRow] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, input.orderId), eq(orders.guestSessionId, input.guestSessionId)))
          .limit(1);
        if (!orderRow) throw notFound('Order not found');
        const order = await this.hydrateOrder(tx, orderRow);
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
        const allergyCallout = this.allergyCallout(input.dto.allergy_flags);

        // One pg client: insert sequentially, never Promise.all (ADR-011).
        const created: OrderItemRow[] = [];
        for (const [index, line] of lines.entries()) {
          const [item] = await tx
            .insert(orderItems)
            .values({
              orderId: order.id,
              menuItemId: line.menuItemId,
              lineNo: firstLineNo + index,
              nameSnapshot: line.nameSnapshot,
              unitPriceSnapshot: money(line.unitPrice),
              qty: line.qty,
              status: fired ? 'fired' : 'pending',
              station: line.station,
              notes: line.notes,
              allergyCallout,
            })
            .returning();
          if (!item) throw new Error('order item insert returned no row');

          if (line.modifiers.length > 0) {
            await tx.insert(orderItemModifiers).values(
              line.modifiers.map((modifier) => ({
                orderItemId: item.id,
                modifierId: modifier.id,
                nameSnapshot: modifier.name,
                priceDeltaSnapshot: money(modifier.priceDelta),
              })),
            );
          }
          created.push(item);
        }

        const totals = computeTotalsFromRows(
          [...order.items, ...created],
          branch.taxRate,
          branch.serviceChargeRate,
        );
        const [updated] = await tx
          .update(orders)
          .set({
            subtotal: money(totals.subtotal),
            taxAmount: money(totals.tax),
            serviceCharge: money(totals.service),
            total: money(totals.total),
            ...(fired ? { status: 'fired' as const } : {}),
          })
          .where(eq(orders.id, order.id))
          .returning();
        if (!updated) throw notFound('Order not found');

        let cursor = BigInt(0);
        if (fired) {
          for (const line of created) {
            cursor = await this.outbox.appendDrizzle(tx, {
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

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorRole: 'guest',
          action: 'order.items_added',
          entity: 'orders',
          entityId: order.id,
          after: { line_ids: created.map((line) => line.id) },
        });

        const loaded = await this.loadOrder(tx, order.id);
        if (!loaded) throw notFound('Order not found');
        return { order: this.toSummary(loaded), order_events_cursor: eventCursor(cursor) };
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [orderRow] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, input.orderId), eq(orders.guestSessionId, input.guestSessionId)))
          .limit(1);
        if (!orderRow) throw notFound('Order not found');
        const order = await this.hydrateOrder(tx, orderRow);
        const line = order.items.find((item) => item.id === input.lineId);
        if (!line) throw notFound('Order line not found');
        if (line.status !== 'pending') {
          throw conflict(
            'line-not-removable',
            'Line cannot be removed',
            'Only pending lines can be removed by the guest.',
          );
        }

        await tx.delete(orderItems).where(eq(orderItems.id, line.id));
        const remaining = order.items.filter((item) => item.id !== line.id);

        const branch = await this.tenancy.orderContext(tx, input.orgId, input.branchId);
        const totals = computeTotalsFromRows(remaining, branch.taxRate, branch.serviceChargeRate);
        const [updated] = await tx
          .update(orders)
          .set({
            subtotal: money(totals.subtotal),
            taxAmount: money(totals.tax),
            serviceCharge: money(totals.service),
            total: money(totals.total),
          })
          .where(eq(orders.id, order.id))
          .returning();
        if (!updated) throw notFound('Order not found');

        const loaded = await this.loadOrder(tx, order.id);
        if (!loaded) throw notFound('Order not found');
        return this.toSummary(loaded);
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [order] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.guestSessionId, input.guestSessionId),
              inArray(orders.status, ACTIVE_STATUSES),
            ),
          )
          .orderBy(desc(orders.createdAt))
          .limit(1);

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
    tx: Transaction,
    input: { branchId: string; tableId: string; orderId: string | null; reason: string | null },
  ): Promise<{ id: string; requestedAt: Date; tableLabel: string }> {
    const table = await this.floor.tableLabel(tx, input.branchId, input.tableId);
    if (!table) throw notFound('Table not found');

    const [request] = await tx
      .insert(humanHelpRequests)
      .values({
        branchId: input.branchId,
        tableId: table.id,
        orderId: input.orderId,
        reason: input.reason,
      })
      .returning({ id: humanHelpRequests.id, requestedAt: humanHelpRequests.requestedAt });
    if (!request) throw new Error('human help insert returned no row');

    await this.outbox.appendDrizzle(tx, {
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const [table] = await tx
          .select({
            id: restaurantTables.id,
            label: restaurantTables.label,
            branchId: restaurantTables.branchId,
          })
          .from(restaurantTables)
          .where(eq(restaurantTables.id, input.dto.table_id))
          .limit(1);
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

        const cursor = await this.outbox.appendDrizzle(tx, {
          aggregateType: 'order',
          aggregateId: order.row.id,
          eventType: 'order.placed',
          branchId: table.branchId,
          payload: this.placedPayload(order.row),
        });

        await this.audit.recordDrizzle(tx, {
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const order = await this.loadOrder(tx, input.orderId);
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
        await tx
          .update(orderItems)
          .set({ status: 'fired' })
          .where(and(eq(orderItems.orderId, order.id), eq(orderItems.status, 'pending')));
        await tx.update(orders).set({ status: 'fired', firedAt }).where(eq(orders.id, order.id));

        await this.outbox.appendDrizzle(tx, {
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

        await tx.insert(orderEvents).values({
          orderId: order.id,
          eventType: 'fired',
          actorType: 'staff',
          actorId: input.staffId,
          payload: { line_ids: pending.map((item) => item.id) },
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const order = await this.loadOrder(tx, input.orderId);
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
          const [approval] = await tx
            .insert(managerApprovals)
            .values({
              branchId: order.branchId,
              orderId: order.id,
              requestedBy: input.staffId,
              action: input.action === 'comp' ? 'comp_item' : 'void_item',
              payload: { line_id: line.id, reason: input.reason },
            })
            .returning({ id: managerApprovals.id });
          if (!approval) throw new Error('manager approval insert returned no row');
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const rows = await tx
          .select()
          .from(managerApprovals)
          .where(
            and(
              eq(managerApprovals.status, 'pending'),
              inArray(managerApprovals.branchId, input.branchIds),
            ),
          )
          .orderBy(asc(managerApprovals.createdAt))
          .limit(100);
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const [approval] = await tx
          .select()
          .from(managerApprovals)
          .where(
            and(
              eq(managerApprovals.id, input.approvalId),
              inArray(managerApprovals.branchId, input.branchIds),
            ),
          )
          .limit(1);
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
            const order = await this.loadOrder(tx, approval.orderId);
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

        const [decided] = await tx
          .update(managerApprovals)
          .set({
            status: input.decision === 'approve' ? 'approved' : 'rejected',
            approvedBy: input.staffId,
            decidedAt: new Date(),
          })
          .where(eq(managerApprovals.id, approval.id))
          .returning();
        if (!decided) throw notFound('Approval not found');

        await this.audit.recordDrizzle(tx, {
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

  async loadOrderForKds(tx: Transaction, orderId: string): Promise<OrderRow | null> {
    return this.loadOrder(tx, orderId);
  }

  /**
   * KDS facade: active tickets are an ordering projection, so `kds` never queries
   * `orders`/`order_items` itself.
   */
  async listKdsOrders(
    tx: Transaction,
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
    const itemStatuses = ['pending', 'fired', 'preparing', 'ready'];
    const ordersWithLiveItems = tx
      .select({ id: orderItems.orderId })
      .from(orderItems)
      .where(inArray(orderItems.status, itemStatuses));

    const activeOrders = await tx
      .select()
      .from(orders)
      .where(
        and(
          inArray(orders.branchId, branchIds),
          inArray(orders.status, ['placed', 'fired', 'partially_ready', 'ready']),
          // Drizzle has no relation filter; an EXISTS-equivalent subquery keeps the
          // 100-ticket limit on orders that actually have live lines (ADR-011).
          inArray(orders.id, ordersWithLiveItems),
        ),
      )
      .orderBy(asc(orders.firedAt), asc(orders.placedAt))
      .limit(100);
    if (activeOrders.length === 0) return [];

    const orderIds = activeOrders.map((order) => order.id);
    const lineRows = await tx
      .select()
      .from(orderItems)
      .where(
        and(
          inArray(orderItems.orderId, orderIds),
          inArray(orderItems.status, itemStatuses),
          ...(station ? [eq(orderItems.station, station)] : []),
        ),
      )
      .orderBy(asc(orderItems.lineNo));

    const tableIds = [
      ...new Set(
        activeOrders.map((order) => order.tableId).filter((id): id is string => Boolean(id)),
      ),
    ];
    const tables =
      tableIds.length > 0
        ? await tx
            .select({ id: restaurantTables.id, label: restaurantTables.label })
            .from(restaurantTables)
            .where(inArray(restaurantTables.id, tableIds))
        : [];
    const tableLabels = new Map(tables.map((table) => [table.id, table.label]));

    return activeOrders
      .map((order) => ({
        id: order.id,
        orderNo: order.orderNo,
        tableLabel: order.tableId ? (tableLabels.get(order.tableId) ?? null) : null,
        channel: order.channel,
        firedAt: order.firedAt,
        allergyFlags: order.allergyFlags,
        items: lineRows
          .filter((item) => item.orderId === order.id)
          .map((item) => ({
            id: item.id,
            nameSnapshot: item.nameSnapshot,
            qty: item.qty,
            station: item.station,
            notes: item.notes,
            allergyCallout: item.allergyCallout,
            status: item.status,
          })),
      }))
      .filter((order) => order.items.length > 0);
  }

  /** Payments facade: an order a guest session owns, for pay/split/tip/receipt. */
  async getGuestOrderForPayment(
    tx: Transaction,
    orderId: string,
    guestSessionId: string,
  ): Promise<{
    id: string;
    branchId: string;
    tableId: string | null;
    orderNo: string;
    total: Decimal;
    currency: string;
    status: string;
  } | null> {
    const [row] = await tx
      .select({
        id: orders.id,
        branchId: orders.branchId,
        tableId: orders.tableId,
        orderNo: orders.orderNo,
        total: orders.total,
        currency: orders.currency,
        status: orders.status,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.guestSessionId, guestSessionId)))
      .limit(1);
    if (!row) return null;
    return { ...row, total: new Decimal(row.total) };
  }

  async getOrderForSettlement(
    tx: Transaction,
    orderId: string,
  ): Promise<{
    id: string;
    branchId: string;
    tableId: string | null;
    total: Decimal;
    status: string;
  } | null> {
    const [row] = await tx
      .select({
        id: orders.id,
        branchId: orders.branchId,
        tableId: orders.tableId,
        total: orders.total,
        status: orders.status,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!row) return null;
    return { ...row, total: new Decimal(row.total) };
  }

  /** Receipt header for the guest surface (payments render, ordering owns the row). */
  async getOrderReceiptHeader(
    tx: Transaction,
    orderId: string,
    guestSessionId: string,
  ): Promise<{
    id: string;
    orderNo: string;
    subtotal: Decimal;
    taxAmount: Decimal;
    serviceCharge: Decimal;
    discountAmount: Decimal;
    total: Decimal;
  } | null> {
    const [row] = await tx
      .select({
        id: orders.id,
        orderNo: orders.orderNo,
        subtotal: orders.subtotal,
        taxAmount: orders.taxAmount,
        serviceCharge: orders.serviceCharge,
        discountAmount: orders.discountAmount,
        total: orders.total,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.guestSessionId, guestSessionId)))
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      orderNo: row.orderNo,
      subtotal: new Decimal(row.subtotal),
      taxAmount: new Decimal(row.taxAmount),
      serviceCharge: new Decimal(row.serviceCharge),
      discountAmount: new Decimal(row.discountAmount),
      total: new Decimal(row.total),
    };
  }

  /**
   * Called by payments once the captured total covers the bill. Ordering owns the
   * order row, the `order.closed` event and the floor transition (ADR-001).
   */
  async closeOrderInTx(
    tx: Transaction,
    input: {
      orgId: string;
      orderId: string;
      capturedTotal: Decimal;
      paymentIds: string[];
      actorId?: string | null;
    },
  ): Promise<boolean> {
    const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).limit(1);
    if (!order) return false;
    if (order.status === 'closed') return true;
    if (input.capturedTotal.lt(new Decimal(order.total))) return false;

    await tx
      .update(orders)
      .set({ status: 'closed', closedAt: new Date() })
      .where(eq(orders.id, order.id));

    await this.outbox.appendDrizzle(tx, {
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

    await this.audit.recordDrizzle(tx, {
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
    tx: Transaction,
    input: {
      orgId: string;
      orderId: string;
      lineIds: string[];
      staffId: string;
      roleKey: string | null;
    },
  ): Promise<{ order_id: string; lines: Array<{ line_id: string; station: PrepStation }> }> {
    const order = await this.loadOrder(tx, input.orderId);
    if (!order) throw notFound('Order not found');

    const lines = order.items.filter(
      (item) => input.lineIds.includes(item.id) && item.status !== 'voided',
    );
    if (lines.length === 0) {
      throw conflict('nothing-to-recall', 'Nothing to recall', 'No matching live lines.');
    }

    await tx
      .update(orderItems)
      .set({ status: 'fired' })
      .where(
        inArray(
          orderItems.id,
          lines.map((line) => line.id),
        ),
      );
    await tx.update(orders).set({ status: 'fired' }).where(eq(orders.id, order.id));

    await this.outbox.appendDrizzle(tx, {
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

    await this.audit.recordDrizzle(tx, {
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
    tx: Transaction,
    input: { orgId: string; lineId: string; staffId: string; roleKey: string | null },
  ): Promise<{ line_id: string; order_id: string; status: 'ready'; order_ready: boolean }> {
    const [line] = await tx
      .select({ orderId: orderItems.orderId })
      .from(orderItems)
      .where(eq(orderItems.id, input.lineId))
      .limit(1);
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
    tx: Transaction,
    input: {
      orgId: string;
      orderId: string;
      lineId: string;
      staffId: string;
      roleKey: string | null;
    },
  ): Promise<{ line_id: string; order_id: string; status: 'ready'; order_ready: boolean }> {
    const order = await this.loadOrder(tx, input.orderId);
    if (!order) throw notFound('Order not found');

    const line = order.items.find((item) => item.id === input.lineId);
    if (!line) throw notFound('Order line not found');
    if (line.status === 'voided') {
      throw conflict('line-voided', 'Line is void', 'A voided line cannot be bumped.');
    }

    if (line.status !== 'ready') {
      await tx.update(orderItems).set({ status: 'ready' }).where(eq(orderItems.id, line.id));

      await this.outbox.appendDrizzle(tx, {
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

      await tx.insert(orderEvents).values({
        orderId: order.id,
        eventType: 'line_bumped',
        actorType: 'staff',
        actorId: input.staffId,
        payload: { line_id: line.id, station: line.station },
      });

      await this.audit.recordDrizzle(tx, {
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
      await tx.update(orders).set({ status: 'ready' }).where(eq(orders.id, order.id));
      await this.outbox.appendDrizzle(tx, {
        aggregateType: 'order',
        aggregateId: order.id,
        eventType: 'order.ready',
        branchId: order.branchId,
        payload: { order_id: order.id },
      });
      await tx.insert(orderEvents).values({
        orderId: order.id,
        eventType: 'ready',
        actorType: 'system',
        payload: {},
      });
    } else if (!orderReady) {
      const anyReady = live.some((item) => item.id === line.id || item.status === 'ready');
      if (anyReady && order.status !== 'partially_ready') {
        await tx.update(orders).set({ status: 'partially_ready' }).where(eq(orders.id, order.id));
      }
    }

    return { line_id: line.id, order_id: order.id, status: 'ready', order_ready: orderReady };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Explicit relation load (Drizzle has no `include`). Queries run sequentially:
   * one pg client cannot execute two statements at once (ADR-011).
   */
  private async hydrateOrder(
    tx: Transaction,
    order: OrderBaseRow,
    options: { events?: boolean } = {},
  ): Promise<OrderRow> {
    const itemRows = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id))
      .orderBy(asc(orderItems.lineNo));

    const itemIds = itemRows.map((item) => item.id);
    const modifierRows =
      itemIds.length > 0
        ? await tx
            .select()
            .from(orderItemModifiers)
            .where(inArray(orderItemModifiers.orderItemId, itemIds))
        : [];

    const menuIds = [...new Set(itemRows.map((item) => item.menuItemId))];
    const prepRows =
      menuIds.length > 0
        ? await tx
            .select({ id: menuItems.id, prepMinutes: menuItems.prepMinutes })
            .from(menuItems)
            .where(inArray(menuItems.id, menuIds))
        : [];
    const prepById = new Map(prepRows.map((row) => [row.id, row.prepMinutes]));

    const tableId = order.tableId;
    const table = tableId
      ? ((
          await tx
            .select({ id: restaurantTables.id, label: restaurantTables.label })
            .from(restaurantTables)
            .where(eq(restaurantTables.id, tableId))
            .limit(1)
        )[0] ?? null)
      : null;

    const events = options.events
      ? await tx
          .select({
            eventType: orderEvents.eventType,
            actorType: orderEvents.actorType,
            occurredAt: orderEvents.occurredAt,
            payload: orderEvents.payload,
          })
          .from(orderEvents)
          .where(eq(orderEvents.orderId, order.id))
          .orderBy(asc(orderEvents.id))
          .limit(100)
      : undefined;

    const modifiersByItem = new Map<string, OrderItemModifierRow[]>();
    for (const modifier of modifierRows) {
      const list = modifiersByItem.get(modifier.orderItemId) ?? [];
      list.push(modifier);
      modifiersByItem.set(modifier.orderItemId, list);
    }

    return {
      ...order,
      items: itemRows.map((item) => ({
        ...item,
        modifiers: modifiersByItem.get(item.id) ?? [],
        menuItem:
          prepById.get(item.menuItemId) === undefined
            ? null
            : { prepMinutes: prepById.get(item.menuItemId) ?? 0 },
      })),
      table: table ?? null,
      ...(events ? { events } : {}),
    };
  }

  private async loadOrder(tx: Transaction, orderId: string): Promise<OrderRow | null> {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) return null;
    return this.hydrateOrder(tx, order);
  }

  private async persistOrder(
    tx: Transaction,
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
        taxRate: Decimal;
        serviceChargeRate: Decimal;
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

    await tx.insert(orders).values({
      id: orderId,
      branchId: input.branchId,
      tableId: input.tableId,
      guestSessionId: input.guestSessionId,
      serverStaffId: input.serverStaffId,
      orderNo,
      businessDate: day,
      channel: input.channel,
      status: 'placed',
      subtotal: money(totals.subtotal),
      taxAmount: money(totals.tax),
      serviceCharge: money(totals.service),
      discountAmount: money(totals.discount),
      total: money(totals.total),
      currency: input.branch.currency,
      allergyFlags: input.allergyFlags,
      placedAt,
    });

    const lineRows = input.lines.map((line, index) => ({
      id: randomUUID(),
      orderId,
      menuItemId: line.menuItemId,
      lineNo: index + 1,
      nameSnapshot: line.nameSnapshot,
      unitPriceSnapshot: money(line.unitPrice),
      qty: line.qty,
      status: 'pending',
      station: line.station,
      notes: line.notes,
      allergyCallout,
    }));
    await tx.insert(orderItems).values(lineRows);

    const modifierRows = input.lines.flatMap((line, index) =>
      line.modifiers.map((modifier) => ({
        orderItemId: lineRows[index]?.id ?? randomUUID(),
        modifierId: modifier.id,
        nameSnapshot: modifier.name,
        priceDeltaSnapshot: money(modifier.priceDelta),
      })),
    );
    if (modifierRows.length > 0) {
      await tx.insert(orderItemModifiers).values(modifierRows);
    }

    await tx.insert(orderEvents).values({
      orderId,
      eventType: 'placed',
      actorType: input.actorType,
      actorId: input.actorId,
      payload: { channel: input.channel },
    });

    const row = await this.loadOrder(tx, orderId);
    if (!row) throw new Error('order load after insert returned no row');
    return { row };
  }

  private async applyVoid(
    tx: Transaction,
    input: {
      order: OrderRow;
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

    await tx
      .update(orderItems)
      .set({ status: 'voided', voidReason: input.reason })
      .where(eq(orderItems.id, line.id));

    const rows = await tx
      .select({
        unitPriceSnapshot: orderItems.unitPriceSnapshot,
        qty: orderItems.qty,
        status: orderItems.status,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, input.order.id));
    const live = rows.filter((row) => row.status !== 'voided');
    const branch = await this.tenancy.orderContext(tx, input.orgId, input.order.branchId);
    const totals = computeTotalsFromRows(live, branch.taxRate, branch.serviceChargeRate);
    await tx
      .update(orders)
      .set({
        subtotal: money(totals.subtotal),
        taxAmount: money(totals.tax),
        serviceCharge: money(totals.service),
        total: money(totals.total),
      })
      .where(eq(orders.id, input.order.id));

    await this.outbox.appendDrizzle(tx, {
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

    await tx.insert(orderEvents).values({
      orderId: input.order.id,
      eventType: 'voided',
      actorType: 'staff',
      actorId: input.staffId,
      payload: { line_id: line.id, reason: input.reason },
    });

    await this.audit.recordDrizzle(tx, {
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
    tx: Transaction,
    branchId: string,
    tableId: string | null,
    branchCode: string,
    day: string,
  ): Promise<string> {
    // Serialises concurrent creates for the same branch without a counter table.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${branchId}))`);

    const [countRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(orders)
      .where(and(eq(orders.branchId, branchId), eq(orders.businessDate, day)));
    const sequence = (countRow?.count ?? 0) + 1;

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
    line_id?: string | null;
  }> {
    return items.map((item) => ({
      menu_item_id: item.menu_item_id,
      qty: item.qty,
      modifier_ids: item.modifier_ids ?? [],
      notes: item.notes ?? null,
      line_id: item.line_id ?? null,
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

  private toSummary(row: OrderBaseRow): OrderSummary {
    return {
      id: row.id,
      order_no: row.orderNo,
      status: row.status as OrderSummary['status'],
      channel: row.channel as OrderChannel,
      estimated_prep_min: estimatePrep(row as OrderRow),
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
