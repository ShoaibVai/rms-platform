/**
 * Realtime contracts — Socket.IO namespaces, rooms and the delivery envelope.
 * Mirrors docs/contracts/02-realtime-channels.md. Domain modules never emit
 * sockets directly; events/ owns the gateways.
 */
import { z } from 'zod';
import type { EventType } from './events.js';
import { eventPayloadSchemas, eventTypeSchema } from './events.js';
import { isoDateTimeSchema, moneySchema, uuidSchema } from './primitives.js';

export const NAMESPACES = ['/guest', '/staff', '/kds', '/admin'] as const;
export type Namespace = (typeof NAMESPACES)[number];

export const SOCKET_PATH = '/socket.io';

export const rooms = {
  guestMenu: (branchId: string) => `menu:${branchId}`,
  guestOrder: (orderId: string) => `order:${orderId}`,
  guestTable: (tableId: string) => `table:${tableId}`,
  staffBranch: (branchId: string) => `branch:${branchId}`,
  staffHelp: (branchId: string) => `help:${branchId}`,
  staffApprovals: (branchId: string) => `approvals:${branchId}`,
  kdsBranch: (branchId: string) => `kds:${branchId}`,
  kdsStation: (branchId: string, station: string) => `station:${branchId}:${station}`,
} as const;

export interface RoomJoin {
  namespace: Namespace;
  rooms: string[];
}

export const STATE_RESYNC = 'state.resync';

/** Socket.IO event name carrying an envelope or a `state.resync` message. */
export const REALTIME_EVENT = 'event';

/** Server-side admin aggregate, not a catalog domain event. */
export const KPI_TICK = 'kpi.tick';

export const kpiTickSchema = z.object({
  covers_today: z.number().int().nonnegative(),
  avg_ticket: moneySchema,
  open_tables: z.number().int().nonnegative(),
  kds_load: z.record(z.number().int().nonnegative()),
  sales_today: moneySchema,
});
export type KpiTick = z.infer<typeof kpiTickSchema>;

/** Documented channel payloads, keyed by their envelope `type`. */
export const channelPayloadSchemas = {
  'order.placed': eventPayloadSchemas['order.placed'],
  'order.line_bumped': eventPayloadSchemas['order.line_bumped'],
  'order.ready': eventPayloadSchemas['order.ready'],
  'cart.updated': eventPayloadSchemas['cart.updated'],
  'item.sold_out': eventPayloadSchemas['item.sold_out'],
  'table.status_changed': eventPayloadSchemas['table.status_changed'],
  'human_help.requested': eventPayloadSchemas['human_help.requested'],
  'inventory.low_stock': eventPayloadSchemas['inventory.low_stock'],
  'payment.captured': eventPayloadSchemas['payment.captured'],
  'kpi.tick': kpiTickSchema,
} as const;

export type ChannelPayloadMap = {
  [K in keyof typeof channelPayloadSchemas]: z.infer<(typeof channelPayloadSchemas)[K]>;
};

/** Sent when a client falls > 500 events behind; client re-fetches a snapshot. */
export const stateResyncSchema = z.object({
  type: z.literal(STATE_RESYNC),
  reason: z.enum(['lagging', 'cursor_expired']),
  last_event_id: z.number().int().nonnegative().nullable(),
});
export type StateResync = z.infer<typeof stateResyncSchema>;

export const realtimeMessageSchema = z.union([
  z.object({
    id: z.number().int().nonnegative(),
    type: z.union([eventTypeSchema, z.literal(KPI_TICK)]),
    branch_id: uuidSchema.nullable(),
    occurred_at: isoDateTimeSchema,
    payload: z.unknown(),
  }),
  stateResyncSchema,
]);
export type RealtimeMessage = z.infer<typeof realtimeMessageSchema>;

export interface RealtimeEnvelope<T = unknown> {
  id: number;
  type: EventType | typeof KPI_TICK;
  branch_id: string | null;
  occurred_at: string;
  payload: T;
}
