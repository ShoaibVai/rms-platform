import type { PrismaClient } from '@rms/db';
import { withBranchTenant } from '../core/db.js';
import type { ConsumerDefinition } from '../core/stream-consumer.js';
import type { NotificationDispatcher, NotificationMessage } from '../adapters/notifier.js';

interface Contact {
  email: string | null;
  phone: string | null;
  consent: boolean;
  name: string | null;
}

function pickContact(
  contact: Contact | null,
): { channel: 'email' | 'whatsapp'; to: string } | null {
  if (!contact || !contact.consent) return null;
  if (contact.email) return { channel: 'email', to: contact.email };
  if (contact.phone) return { channel: 'whatsapp', to: contact.phone };
  return null;
}

/**
 * Notify consumer (MGT-15, CUS-05): receipt email on `order.closed` and
 * reservation confirmations. Consent is checked before any channel is used;
 * every message is written to the durable Redis outbox first.
 */
export function createNotifyConsumer(
  prisma: PrismaClient,
  dispatcher: NotificationDispatcher,
): ConsumerDefinition {
  return {
    name: 'notify',
    group: 'worker-notify',
    async handle(envelope, context) {
      if (
        envelope.type !== 'order.closed' &&
        envelope.type !== 'reservation.created' &&
        envelope.type !== 'reservation.updated'
      ) {
        return;
      }
      const branchId = envelope.branch_id;
      if (!branchId) throw new Error(`${envelope.type} without branch_id`);

      const message = await withBranchTenant(prisma, branchId, async (tx, scope) => {
        if (envelope.type === 'order.closed') {
          const payload = envelope.payload as {
            order_id: string;
            totals: { total: string };
          };
          const order = await tx.order.findUnique({
            where: { id: payload.order_id },
            select: {
              orderNo: true,
              guest: { select: { fullName: true, email: true, phone: true, consentContact: true } },
              table: { select: { label: true } },
            },
          });
          if (!order) throw new Error(`order ${payload.order_id} not found for notify`);
          const channel = pickContact(
            order.guest
              ? {
                  email: order.guest.email,
                  phone: order.guest.phone,
                  consent: order.guest.consentContact,
                  name: order.guest.fullName,
                }
              : null,
          );
          if (!channel) return null;

          return {
            id: `${envelope.id}:${channel.channel}:${channel.to}`,
            channel: channel.channel,
            to: channel.to,
            subject: `Your receipt — order ${order.orderNo}`,
            body: `Thanks for dining at ${scope.name}. Order ${order.orderNo}${
              order.table ? ` (table ${order.table.label})` : ''
            } total: ${payload.totals.total} ${scope.currency}.`,
            template: 'receipt',
            data: {
              order_id: payload.order_id,
              order_no: order.orderNo,
              total: payload.totals.total,
            },
            createdAt: new Date().toISOString(),
          } satisfies NotificationMessage;
        }

        const payload = envelope.payload as {
          reservation_id: string;
          slot: string;
          party_size: number;
          status: string;
        };
        const reservation = await tx.reservation.findUnique({
          where: { id: payload.reservation_id },
          select: {
            slot: true,
            partySize: true,
            status: true,
            table: { select: { label: true } },
            guest: { select: { fullName: true, email: true, phone: true, consentContact: true } },
          },
        });
        if (!reservation) throw new Error(`reservation ${payload.reservation_id} not found`);
        const channel = pickContact(
          reservation.guest
            ? {
                email: reservation.guest.email,
                phone: reservation.guest.phone,
                consent: reservation.guest.consentContact,
                name: reservation.guest.fullName,
              }
            : null,
        );
        if (!channel) return null;

        return {
          id: `${envelope.id}:${channel.channel}:${channel.to}`,
          channel: channel.channel,
          to: channel.to,
          subject: `Reservation ${reservation.status} — ${scope.name}`,
          body: `Your table for ${reservation.partySize} on ${reservation.slot} is ${reservation.status}.`,
          template:
            envelope.type === 'reservation.created'
              ? 'reservation_confirmation'
              : 'reservation_update',
          data: {
            reservation_id: payload.reservation_id,
            slot: reservation.slot,
            party_size: reservation.partySize,
            table_label: reservation.table?.label ?? null,
          },
          createdAt: new Date().toISOString(),
        } satisfies NotificationMessage;
      });

      if (!message) {
        context.metrics.inc('rms_worker_notify_total', { outcome: 'skipped_no_consent' });
        return;
      }

      await dispatcher.enqueue(message);
      context.metrics.inc('rms_worker_notify_total', {
        outcome: 'queued',
        channel: message.channel,
      });
      context.logger.info(
        { notificationId: message.id, channel: message.channel, template: message.template },
        'notification enqueued',
      );
    },
  };
}
