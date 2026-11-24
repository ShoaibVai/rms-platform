import type { Logger } from 'pino';
import { eq } from '@rms/db/drizzle';
import { orders, printJobs, restaurantTables } from '@rms/db/drizzle';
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

      logger.debug({ type: envelope.type }, 'kot-print ignores event');
    },
  };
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
  let delivered = 0;
  const failures: string[] = [];
  for (const target of input.options.targets) {
    try {
      await input.options.transport.send(target, input.bytes);
      delivered += 1;
    } catch (error) {
      failures.push(`${target.raw}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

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
