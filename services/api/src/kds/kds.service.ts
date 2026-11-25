import { Injectable } from '@nestjs/common';
import type {
  KdsTicket,
  KdsTicketsResponse,
  OrderItemStatus,
  PrepStation,
  PrintJobsResponse,
} from '@rms/shared-types';
import { desc, eq, printJobs } from '@rms/db/drizzle';
import { notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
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
    private readonly outbox: OutboxService,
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
   * UI-25 reprint (ADR-014). The api writes the durable `queued` job row and the
   * `print.requested` outbox row in the same transaction, then the audit entry.
   * `worker-kot-print` owns every later transition (`printed`/`partial`/`failed`);
   * nothing here touches printer state.
   */
  async reprint(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKey: string | null;
    orderId: string;
  }): Promise<{ order_id: string; status: 'queued'; print_job_id: string }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const order = await this.ordering.getOrderForSettlement(tx, input.orderId);
        if (!order) throw notFound('Order not found');

        const [job] = await tx
          .insert(printJobs)
          .values({
            branchId: order.branchId,
            orderId: order.id,
            kind: 'kot_reprint',
            station: null,
            status: 'queued',
            attempts: 0,
            requestedBy: input.staffId,
          })
          .returning({ id: printJobs.id });
        if (!job) throw new Error('print job insert returned no row');

        await this.outbox.appendDrizzle(tx, {
          aggregateType: 'print_job',
          aggregateId: job.id,
          eventType: 'print.requested',
          branchId: order.branchId,
          payload: {
            print_job_id: job.id,
            order_id: order.id,
            kind: 'kot_reprint',
            station: null,
            requested_by: input.staffId,
            requested_at: new Date().toISOString(),
          },
        });

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: order.branchId,
          actorId: input.staffId,
          actorRole: input.roleKey,
          action: 'kds.reprint_requested',
          entity: 'orders',
          entityId: order.id,
          after: { print_job_id: job.id },
        });

        return { order_id: order.id, status: 'queued' as const, print_job_id: job.id };
      },
    );
  }

  /** OPS-09 / UI-25 admin read: recent printer state for a branch. */
  async listPrintJobs(input: {
    orgId: string;
    branchIds: string[];
    branchId: string;
    limit: number;
  }): Promise<PrintJobsResponse> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const rows = await tx
          .select()
          .from(printJobs)
          .where(eq(printJobs.branchId, input.branchId))
          .orderBy(desc(printJobs.createdAt))
          .limit(input.limit);

        return {
          branch_id: input.branchId,
          jobs: rows.map((row) => ({
            id: row.id,
            branch_id: row.branchId,
            order_id: row.orderId,
            kind: row.kind as PrintJobsResponse['jobs'][number]['kind'],
            station: row.station as PrepStation | null,
            status: row.status as PrintJobsResponse['jobs'][number]['status'],
            attempts: row.attempts,
            printer_target: row.printerTarget,
            requested_by: row.requestedBy,
            last_error: row.error,
            created_at: row.createdAt.toISOString(),
            printed_at: row.printedAt?.toISOString() ?? null,
          })),
        };
      },
    );
  }
}
