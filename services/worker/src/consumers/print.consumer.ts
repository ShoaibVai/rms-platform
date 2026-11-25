import type { Logger } from 'pino';
import { and, eq, ne, sql } from '@rms/db/drizzle';
import { orderItems, orders, printJobs, restaurantTables } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import type { Metrics } from '../core/metrics.js';
import type { ConsumerDefinition } from '../core/stream-consumer.js';
import { withBranchTenant } from '../core/db.js';
import type { PrinterTarget, PrinterTransport } from '../adapters/printer.js';
import { buildKotTicket } from '../lib/escpos.js';

export interface PrintConsumerOptions {
  db: DatabaseClient;
  transport: PrinterTransport;
  targets: PrinterTarget[];
}

/**
 * KOT print consumer: `order.placed` is a full ticket, `order.item_added` is an
 * add-on ticket. A partial printer outage is logged but does not reprint on the
 * printers that already succeeded. Every attempt is recorded in `print_jobs`
 * (OPS-09/UI-25).
 */
export function createPrintConsumer(options: PrintConsumerOptions): ConsumerDefinition {
  return {
    name: 'kot-print',
    group: 'worker-kot-print',
    async handle(envelope, context) {
      const { logger, metrics } = context;
      if (options.targets.length === 0) {
        // A reprint has a durable job row; close it so operators see why nothing printed.
        if (envelope.type === 'print.requested' && envelope.branch_id) {
          const payload = envelope.payload as { print_job_id: string };
          await withBranchTenant(options.db, envelope.branch_id, async (tx) => {
            await tx
              .update(printJobs)
              .set({ status: 'failed', error: 'no PRINTER_ENDPOINTS configured', printedAt: null })
              .where(eq(printJobs.id, payload.print_job_id));
          });
        }
        logger.info({ type: envelope.type }, 'KOT print skipped: no PRINTER_ENDPOINTS');
        metrics.inc('rms_worker_print_jobs_total', { outcome: 'skipped_no_printer' });
        return;
      }
      const branchId = envelope.branch_id;
      if (!branchId) {
        metrics.inc('rms_worker_print_jobs_total', { outcome: 'skipped_no_branch' });
        return;
      }

      if (envelope.type === 'order.placed') {
        const payload = envelope.payload as {
          order_id: string;
          order_no: string;
          table_id: string | null;
          channel: string;
          items: Array<{
            name: string;
            qty: number;
            station: string;
            notes: string | null;
            allergy_callout: string | null;
          }>;
          allergy_flags: string[];
        };

        const tableLabel = await withBranchTenant(options.db, branchId, async (tx) => {
          if (!payload.table_id) return null;
          const [table] = await tx
            .select({ label: restaurantTables.label })
            .from(restaurantTables)
            .where(eq(restaurantTables.id, payload.table_id))
            .limit(1);
          return table?.label ?? null;
        });

        const bytes = buildKotTicket({
          kind: 'new',
          orderNo: payload.order_no,
          tableLabel,
          channel: payload.channel,
          placedAt: envelope.occurred_at,
          allergyFlags: payload.allergy_flags,
          items: payload.items.map((item) => ({
            name: item.name,
            qty: item.qty,
            station: item.station,
            notes: item.notes,
            allergyCallout: item.allergy_callout,
          })),
        });
        await recordAttempt({
          db: options.db,
          branchId,
          orderId: payload.order_id,
          kind: 'kot_new',
          bytes,
          envelopeType: envelope.type,
          options,
          context,
        });
        return;
      }

      if (envelope.type === 'order.item_added') {
        const payload = envelope.payload as {
          order_id: string;
          line: {
            name: string;
            qty: number;
            station: string;
            status: string;
          };
        };

        const header = await withBranchTenant(options.db, branchId, async (tx) => {
          const [order] = await tx
            .select({
              orderNo: orders.orderNo,
              channel: orders.channel,
              allergyFlags: orders.allergyFlags,
              tableLabel: restaurantTables.label,
            })
            .from(orders)
            .leftJoin(restaurantTables, eq(restaurantTables.id, orders.tableId))
            .where(eq(orders.id, payload.order_id))
            .limit(1);
          return order ?? null;
        });
        if (!header) {
          metrics.inc('rms_worker_print_jobs_total', { outcome: 'skipped_missing_order' });
          return;
        }

        const bytes = buildKotTicket({
          kind: 'add',
          orderNo: header.orderNo,
          tableLabel: header.tableLabel ?? null,
          channel: header.channel,
          placedAt: envelope.occurred_at,
          allergyFlags: header.allergyFlags,
          items: [
            {
              name: payload.line.name,
              qty: payload.line.qty,
              station: payload.line.station,
              notes: null,
              allergyCallout: null,
            },
          ],
        });
        await recordAttempt({
          db: options.db,
          branchId,
          orderId: payload.order_id,
          kind: 'kot_add',
          bytes,
          envelopeType: envelope.type,
          options,
          context,
        });
        return;
      }

      if (envelope.type === 'print.requested') {
        const payload = envelope.payload as {
          print_job_id: string;
          order_id: string;
          kind: string;
          station: string | null;
          requested_at: string;
        };

        const header = await withBranchTenant(options.db, branchId, async (tx) => {
          const [order] = await tx
            .select({
              orderNo: orders.orderNo,
              channel: orders.channel,
              allergyFlags: orders.allergyFlags,
              tableLabel: restaurantTables.label,
            })
            .from(orders)
            .leftJoin(restaurantTables, eq(restaurantTables.id, orders.tableId))
            .where(eq(orders.id, payload.order_id))
            .limit(1);
          return order ?? null;
        });
        if (!header) {
          await closeRequestedJob(options, branchId, payload.print_job_id, 'order not found');
          metrics.inc('rms_worker_print_jobs_total', { outcome: 'skipped_missing_order' });
          return;
        }

        const lines = await withBranchTenant(options.db, branchId, async (tx) =>
          tx
            .select({
              name: orderItems.nameSnapshot,
              qty: orderItems.qty,
              station: orderItems.station,
              notes: orderItems.notes,
              allergyCallout: orderItems.allergyCallout,
            })
            .from(orderItems)
            .where(and(eq(orderItems.orderId, payload.order_id), ne(orderItems.status, 'voided'))),
        );

        const bytes = buildKotTicket({
          kind: 'reprint',
          orderNo: header.orderNo,
          tableLabel: header.tableLabel ?? null,
          channel: header.channel,
          placedAt: payload.requested_at,
          allergyFlags: header.allergyFlags,
          items: lines.map((line) => ({
            name: line.name,
            qty: line.qty,
            station: line.station,
            notes: line.notes,
            allergyCallout: line.allergyCallout,
          })),
        });

        const { delivered, failures } = await dispatch(options, bytes);
        const status =
          delivered === options.targets.length ? 'printed' : delivered > 0 ? 'partial' : 'failed';
        await withBranchTenant(options.db, branchId, async (tx) => {
          await tx
            .update(printJobs)
            .set({
              status,
              attempts: sql`${printJobs.attempts} + ${options.targets.length}`,
              printerTarget: options.targets.map((target) => target.raw).join(','),
              error: failures.length > 0 ? failures.join('; ') : null,
              printedAt: delivered > 0 ? new Date() : null,
            })
            .where(eq(printJobs.id, payload.print_job_id));
        });

        if (delivered > 0) {
          metrics.inc('rms_worker_print_jobs_total', { outcome: 'printed' }, delivered);
          metrics.inc('rms_worker_print_bytes_total', {}, bytes.length);
          logger.info(
            { printJobId: payload.print_job_id, delivered, bytes: bytes.length },
            'reprint dispatched',
          );
        }
        if (failures.length > 0) {
          logger.warn({ printJobId: payload.print_job_id, delivered, failures }, 'reprint failed');
        }
        if (delivered === 0) throw new Error(`all printers failed: ${failures.join('; ')}`);
        return;
      }

      logger.debug({ type: envelope.type }, 'kot-print ignores event');
    },
  };
}

async function dispatch(
  options: PrintConsumerOptions,
  bytes: Buffer,
): Promise<{ delivered: number; failures: string[] }> {
  let delivered = 0;
  const failures: string[] = [];
  for (const target of options.targets) {
    try {
      await options.transport.send(target, bytes);
      delivered += 1;
    } catch (error) {
      failures.push(`${target.raw}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { delivered, failures };
}

async function closeRequestedJob(
  options: PrintConsumerOptions,
  branchId: string,
  printJobId: string,
  error: string,
): Promise<void> {
  await withBranchTenant(options.db, branchId, async (tx) => {
    await tx.update(printJobs).set({ status: 'failed', error }).where(eq(printJobs.id, printJobId));
  });
}

async function recordAttempt(input: {
  db: DatabaseClient;
  branchId: string;
  orderId: string;
  kind: 'kot_new' | 'kot_add';
  bytes: Buffer;
  envelopeType: string;
  options: PrintConsumerOptions;
  context: { logger: Logger; metrics: Metrics };
}): Promise<void> {
  const { delivered, failures } = await dispatch(input.options, input.bytes);

  const status =
    delivered === input.options.targets.length ? 'printed' : delivered > 0 ? 'partial' : 'failed';
  const error = failures.length > 0 ? failures.join('; ') : null;

  await withBranchTenant(input.db, input.branchId, async (tx) => {
    await tx.insert(printJobs).values({
      branchId: input.branchId,
      orderId: input.orderId,
      kind: input.kind,
      station: null,
      status,
      attempts: input.options.targets.length,
      printerTarget: input.options.targets.map((target) => target.raw).join(','),
      payloadHash: null,
      error,
      printedAt: delivered > 0 ? new Date() : null,
    });
  });

  if (delivered > 0) {
    input.context.metrics.inc('rms_worker_print_jobs_total', { outcome: 'printed' }, delivered);
    input.context.metrics.inc('rms_worker_print_bytes_total', {}, input.bytes.length);
    input.context.logger.info(
      { eventType: input.envelopeType, delivered, bytes: input.bytes.length },
      'KOT print dispatched',
    );
  }
  if (failures.length > 0) {
    input.context.logger.warn(
      { eventType: input.envelopeType, delivered, failures },
      'one or more printers failed for this ticket',
    );
  }
  if (delivered === 0) {
    input.context.metrics.inc('rms_worker_print_jobs_total', { outcome: 'failed' });
    throw new Error(`all printers failed: ${failures.join('; ')}`);
  }
}
