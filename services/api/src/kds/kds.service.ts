import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  KdsTicket,
  KdsTicketsResponse,
  OrderItemStatus,
  PrepStation,
} from '@rms/shared-types';
import { notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OrderingService } from '../ordering/ordering.service.js';

/**
 * KDS bounded context (OPS-02/03, SCR-08/09). Reads tickets and mutates line state
 * through ordering's facade — it never touches `orders`/`order_items` directly.
 * The facade receives the Drizzle tenant transaction (ADR-011).
 */
@Injectable()
export class KdsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly ordering: OrderingService,
    private readonly audit: AuditService,
  ) {}

  async getTickets(input: {
    orgId: string;
    branchIds: string[];
    station?: string | undefined;
  }): Promise<KdsTicketsResponse> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const orders = await this.ordering.listKdsOrders(tx, input.branchIds, input.station);

        const tickets: KdsTicket[] = orders.map((order) => ({
          order_id: order.id,
          order_no: order.orderNo,
          table_label: order.tableLabel ?? '—',
          channel: order.channel as KdsTicket['channel'],
          fired_at: order.firedAt?.toISOString() ?? null,
          items: order.items.map((item) => ({
            line_id: item.id,
            name: item.nameSnapshot,
            qty: item.qty,
            station: item.station as PrepStation,
            notes: item.notes,
            allergy_callout: item.allergyCallout,
            status: item.status as OrderItemStatus,
          })),
          allergy_flags: order.allergyFlags,
        }));

        return { tickets, snapshot_at: new Date().toISOString() };
      },
    );
  }

  async bump(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKey: string | null;
    lineId: string;
  }): Promise<{ line_id: string; order_id: string; status: 'ready'; order_ready: boolean }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      (tx) =>
        this.ordering.bumpLineByLineIdInTx(tx, {
          orgId: input.orgId,
          lineId: input.lineId,
          staffId: input.staffId,
          roleKey: input.roleKey,
        }),
    );
  }

  /** UI-25: recall re-fires the selected lines and reopens the ticket. */
  async recall(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKey: string | null;
    orderId: string;
    lineIds: string[];
  }): Promise<{ order_id: string; lines: Array<{ line_id: string; station: PrepStation }> }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      (tx) =>
        this.ordering.recallLinesInTx(tx, {
          orgId: input.orgId,
          orderId: input.orderId,
          lineIds: input.lineIds,
          staffId: input.staffId,
          roleKey: input.roleKey,
        }),
    );
  }

  /**
   * UI-25 reprint with audit. The print job itself is a worker concern (Phase 3);
   * the audit row is the print log in Phase 2.
   */
  async reprint(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKey: string | null;
    orderId: string;
  }): Promise<{ order_id: string; status: 'queued'; print_log_id: string }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const order = await this.ordering.getOrderForSettlement(tx, input.orderId);
        if (!order) throw notFound('Order not found');

        const printLogId = randomUUID();
        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: order.branchId,
          actorId: input.staffId,
          actorRole: input.roleKey,
          action: 'kds.reprint_requested',
          entity: 'orders',
          entityId: order.id,
          after: { print_log_id: printLogId },
        });

        return { order_id: order.id, status: 'queued', print_log_id: printLogId };
      },
    );
  }
}
