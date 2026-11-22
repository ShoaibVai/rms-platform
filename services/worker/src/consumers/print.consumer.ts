import type { PrismaClient } from '@rms/db';
import type { Logger } from 'pino';
import type { Metrics } from '../core/metrics.js';
import type { ConsumerDefinition } from '../core/stream-consumer.js';
import { withBranchTenant } from '../core/db.js';
import type { PrinterTarget, PrinterTransport } from '../adapters/printer.js';
import { buildKotTicket } from '../lib/escpos.js';

export interface PrintConsumerOptions {
  prisma: PrismaClient;
  transport: PrinterTransport;
  targets: PrinterTarget[];
}

/**
 * KOT print consumer: `order.placed` is a full ticket, `order.item_added` is an
 * add-on ticket. A partial printer outage is logged but does not reprint on the
 * printers that already succeeded.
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

        const tableLabel = await withBranchTenant(options.prisma, branchId, async (tx) => {
          if (!payload.table_id) return null;
          const table = await tx.restaurantTable.findUnique({
            where: { id: payload.table_id },
            select: { label: true },
          });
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
        await sendToTargets(options, bytes, envelope.type, envelope.id, context);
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

        const header = await withBranchTenant(options.prisma, branchId, async (tx) => {
          const order = await tx.order.findUnique({
            where: { id: payload.order_id },
            select: {
              orderNo: true,
              channel: true,
              allergyFlags: true,
              table: { select: { label: true } },
            },
          });
          return order;
        });
        if (!header) {
          metrics.inc('rms_worker_print_jobs_total', { outcome: 'skipped_missing_order' });
          return;
        }

        const bytes = buildKotTicket({
          kind: 'add',
          orderNo: header.orderNo,
          tableLabel: header.table?.label ?? null,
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
        await sendToTargets(options, bytes, envelope.type, envelope.id, context);
        return;
      }

      logger.debug({ type: envelope.type }, 'kot-print ignores event');
    },
  };
}

async function sendToTargets(
  options: PrintConsumerOptions,
  bytes: Buffer,
  eventType: string,
  eventId: number,
  context: { logger: Logger; metrics: Metrics },
): Promise<void> {
  const failures: string[] = [];
  let delivered = 0;
  for (const target of options.targets) {
    try {
      await options.transport.send(target, bytes);
      delivered += 1;
    } catch (error) {
      failures.push(`${target.raw}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (delivered > 0) {
    context.metrics.inc('rms_worker_print_jobs_total', { outcome: 'printed' }, delivered);
    context.metrics.inc('rms_worker_print_bytes_total', {}, bytes.length);
    context.logger.info(
      { eventType, eventId, delivered, bytes: bytes.length },
      'KOT print dispatched',
    );
  }
  if (failures.length > 0) {
    context.logger.warn(
      { eventType, eventId, delivered, failures },
      'one or more printers failed for this ticket',
    );
  }
  if (delivered === 0) {
    context.metrics.inc('rms_worker_print_jobs_total', { outcome: 'failed' });
    throw new Error(`all printers failed: ${failures.join('; ')}`);
  }
}
