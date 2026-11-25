/**
 * Domain event contracts — the single definition consumed by api, worker,
 * voice-gateway and every app. Mirrors docs/contracts/03-event-catalog.md.
 *
 * Naming: {aggregate}.{action}, past tense, snake_case.
 * Breaking payload change: new type with `_v2`, both supported for one release.
 */
import { z } from 'zod';
import { isoDateTimeSchema, moneySchema, uuidSchema } from './primitives.js';

export const EVENT_TYPES = [
  // Ordering
  'order.placed',
  'order.fired',
  'order.item_added',
  'order.item_voided',
  'order.line_bumped',
  'order.ready',
  'order.closed',
  // Cart & printing (ADR-013, ADR-014)
  'cart.updated',
  'print.requested',
  // Menu & availability
  'item.sold_out',
  'item.restored',
  'menu.published',
  // Floor & reservations
  'table.status_changed',
  'reservation.created',
  'reservation.updated',
  'human_help.requested',
  'human_help.resolved',
  // Payments
  'payment.captured',
  'payment.failed',
  'refund.issued',
  // Inventory & procurement
  'inventory.deducted',
  'inventory.low_stock',
  'inventory.adjusted',
  'po.received',
  // Staffing
  'shift.opened',
  'shift.closed',
  'clock.in',
  'clock.out',
  // Voice (MGT-18)
  'voice.session_started',
  'voice.cart_first_item',
  'voice.checkout_intended',
  'voice.handoff',
  'voice.session_ended',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const eventTypeSchema = z.enum(EVENT_TYPES);

export const ORDER_CHANNELS = ['qr', 'waiter', 'voice'] as const;
export const orderChannelSchema = z.enum(ORDER_CHANNELS);
export type OrderChannel = z.infer<typeof orderChannelSchema>;

export const PREP_STATIONS = ['grill', 'fry', 'cold', 'bar', 'pastry', 'expo'] as const;
export const prepStationSchema = z.enum(PREP_STATIONS);
export type PrepStation = z.infer<typeof prepStationSchema>;

export const ORDER_STATUSES = [
  'draft',
  'placed',
  'fired',
  'partially_ready',
  'ready',
  'served',
  'closed',
  'voided',
  'unpaid',
] as const;
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_ITEM_STATUSES = [
  'pending',
  'fired',
  'preparing',
  'ready',
  'served',
  'voided',
] as const;
export const orderItemStatusSchema = z.enum(ORDER_ITEM_STATUSES);
export type OrderItemStatus = (typeof ORDER_ITEM_STATUSES)[number];

export const TABLE_STATUSES = ['available', 'occupied', 'reserved', 'dirty', 'blocked'] as const;
export const tableStatusSchema = z.enum(TABLE_STATUSES);

export const PAYMENT_METHODS = ['card', 'upi_qr', 'wallet', 'cash'] as const;
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_PROVIDERS = ['stripe', 'razorpay', 'cash', 'qr'] as const;
export const paymentProviderSchema = z.enum(PAYMENT_PROVIDERS);
export type PaymentProviderName = (typeof PAYMENT_PROVIDERS)[number];

export const VOICE_OUTCOMES = ['converted', 'abandoned', 'handoff', 'error'] as const;
export const voiceOutcomeSchema = z.enum(VOICE_OUTCOMES);

/** `cart_drafts_status_check` (ADR-013). */
export const CART_STATUSES = ['open', 'converted', 'abandoned', 'expired'] as const;
export const cartStatusSchema = z.enum(CART_STATUSES);
export type CartStatus = (typeof CART_STATUSES)[number];

/** `print_jobs_kind_check` (ADR-014). */
export const PRINT_JOB_KINDS = ['kot_new', 'kot_add', 'kot_reprint', 'receipt'] as const;
export const printJobKindSchema = z.enum(PRINT_JOB_KINDS);
export type PrintJobKind = (typeof PRINT_JOB_KINDS)[number];

/** `print_jobs_status_check`; the worker owns every transition after `queued`. */
export const PRINT_JOB_STATUSES = [
  'queued',
  'printing',
  'printed',
  'partial',
  'failed',
  'skipped',
] as const;
export const printJobStatusSchema = z.enum(PRINT_JOB_STATUSES);
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

export const orderPlacedPayloadSchema = z.object({
  order_id: uuidSchema,
  order_no: z.string().min(1),
  table_id: uuidSchema.nullable(),
  channel: orderChannelSchema,
  items: z.array(
    z.object({
      line_id: uuidSchema,
      name: z.string(),
      qty: z.number().int().positive(),
      station: prepStationSchema,
      notes: z.string().nullable(),
      allergy_callout: z.string().nullable(),
      status: orderItemStatusSchema,
    }),
  ),
  allergy_flags: z.array(z.string()),
  totals: z.object({
    subtotal: moneySchema,
    tax: moneySchema,
    total: moneySchema,
  }),
});

export const orderFiredPayloadSchema = z.object({
  order_id: uuidSchema,
  fired_at: isoDateTimeSchema,
  lines: z.array(
    z.object({
      line_id: uuidSchema,
      station: prepStationSchema,
    }),
  ),
});

export const orderItemAddedPayloadSchema = z.object({
  order_id: uuidSchema,
  line: z.object({
    line_id: uuidSchema,
    menu_item_id: uuidSchema,
    name: z.string(),
    qty: z.number().int().positive(),
    station: prepStationSchema,
    status: orderItemStatusSchema,
  }),
});

export const orderItemVoidedPayloadSchema = z.object({
  order_id: uuidSchema,
  line_id: uuidSchema,
  reason: z.string(),
  approved_by: uuidSchema.nullable(),
});

export const orderLineBumpedPayloadSchema = z.object({
  order_id: uuidSchema,
  line_id: uuidSchema,
  station: prepStationSchema,
});

export const orderReadyPayloadSchema = z.object({
  order_id: uuidSchema,
});

export const orderClosedPayloadSchema = z.object({
  order_id: uuidSchema,
  totals: z.object({
    subtotal: moneySchema,
    tax: moneySchema,
    total: moneySchema,
  }),
  payment_ids: z.array(uuidSchema),
});

// ---------------------------------------------------------------------------
// Cart & printing (ADR-013, ADR-014)
// ---------------------------------------------------------------------------

/**
 * One cart line as the guest PWA, the voice gateway and the cart event all see
 * it. Snapshots (`name`, `unit_price`, modifier names/prices) are immutable once
 * written (ADR-013); the cart is the pre-order draft, not an order.
 */
export const cartEventLineSchema = z.object({
  line_id: uuidSchema,
  menu_item_id: uuidSchema,
  name: z.string(),
  qty: z.number().int().positive(),
  unit_price: moneySchema,
  modifiers: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      price_delta: moneySchema,
    }),
  ),
  notes: z.string().nullable(),
});
export type CartEventLine = z.infer<typeof cartEventLineSchema>;

export const cartTotalsSchema = z.object({
  subtotal: moneySchema,
  tax: moneySchema,
  service_charge: moneySchema,
  discount: moneySchema,
  total: moneySchema,
});

/** UI-13 allergy/dietary chips; persisted on `cart_drafts.allergy_flags`. */
export const cartFiltersSchema = z.object({
  allergens: z.array(z.string()).default([]),
});
export type CartFilters = z.infer<typeof cartFiltersSchema>;

/**
 * Full cart snapshot (ADR-013 §3). Clients ignore a snapshot whose `version` is
 * not greater than the last one they applied, and checkout echoes `cart_version`
 * so an offline replay that raced a mutation gets `409` instead of a lost item.
 */
export const cartUpdatedPayloadSchema = z.object({
  cart_id: uuidSchema,
  guest_session_id: uuidSchema,
  table_id: uuidSchema.nullable(),
  version: z.number().int().nonnegative(),
  status: cartStatusSchema,
  items: z.array(cartEventLineSchema),
  totals: cartTotalsSchema,
  filters: cartFiltersSchema,
  allergy_flags: z.array(z.string()),
  updated_at: isoDateTimeSchema,
});
export type CartUpdatedPayload = z.infer<typeof cartUpdatedPayloadSchema>;

/**
 * Command for `worker-kot-print` (ADR-014). The api writes the `queued` job row
 * and this event in one transaction; the worker owns every later transition.
 * No client room receives it — it is a worker instruction, not a UI delta.
 */
export const printRequestedPayloadSchema = z.object({
  print_job_id: uuidSchema,
  order_id: uuidSchema,
  kind: printJobKindSchema,
  station: prepStationSchema.nullable(),
  requested_by: uuidSchema.nullable(),
  requested_at: isoDateTimeSchema,
});
export type PrintRequestedPayload = z.infer<typeof printRequestedPayloadSchema>;

// ---------------------------------------------------------------------------
// Menu & availability
// ---------------------------------------------------------------------------

export const itemSoldOutPayloadSchema = z.object({
  menu_item_id: uuidSchema,
  name: z.string(),
  suggestions: z.array(uuidSchema),
});

export const itemRestoredPayloadSchema = z.object({
  menu_item_id: uuidSchema,
});

export const menuPublishedPayloadSchema = z.object({
  branch_id: uuidSchema,
  menu_version: z.number().int().positive(),
});

// ---------------------------------------------------------------------------
// Floor & reservations
// ---------------------------------------------------------------------------

export const tableStatusChangedPayloadSchema = z.object({
  table_id: uuidSchema,
  label: z.string(),
  status: tableStatusSchema,
  open_order_id: uuidSchema.nullable(),
  seats: z.number().int().positive(),
});

export const reservationCreatedPayloadSchema = z.object({
  reservation_id: uuidSchema,
  slot: isoDateTimeSchema,
  party_size: z.number().int().positive(),
  status: z.enum(['pending', 'confirmed', 'seated', 'no_show', 'cancelled']),
  guest_id: uuidSchema.nullable(),
});

export const reservationUpdatedPayloadSchema = reservationCreatedPayloadSchema;

export const humanHelpRequestedPayloadSchema = z.object({
  request_id: uuidSchema,
  table_id: uuidSchema,
  table_label: z.string().optional(),
  reason: z.string().nullable(),
  requested_at: isoDateTimeSchema,
});

export const humanHelpResolvedPayloadSchema = z.object({
  request_id: uuidSchema,
  staff_id: uuidSchema,
});

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

export const paymentCapturedPayloadSchema = z.object({
  payment_id: uuidSchema,
  order_id: uuidSchema,
  amount: moneySchema,
  tip_amount: moneySchema,
  method: paymentMethodSchema,
  provider: paymentProviderSchema,
});

export const paymentFailedPayloadSchema = z.object({
  payment_id: uuidSchema,
  order_id: uuidSchema,
  reason_code: z.string(),
});

export const refundIssuedPayloadSchema = z.object({
  payment_id: uuidSchema,
  order_id: uuidSchema,
  amount: moneySchema,
});

// ---------------------------------------------------------------------------
// Inventory & procurement
// ---------------------------------------------------------------------------

export const inventoryDeductedPayloadSchema = z.object({
  ingredient_id: uuidSchema,
  qty: z.string().regex(/^-?\d+\.\d{3}$/),
  order_id: uuidSchema,
});

export const inventoryLowStockPayloadSchema = z.object({
  ingredient_id: uuidSchema,
  name: z.string(),
  qty_on_hand: z.string().regex(/^-?\d+\.\d{3}$/),
  reorder_level: z.string().regex(/^-?\d+\.\d{3}$/),
  unit: z.string().optional(),
});

export const inventoryAdjustedPayloadSchema = z.object({
  ingredient_id: uuidSchema,
  delta: z.string().regex(/^-?\d+\.\d{3}$/),
  reason: z.string(),
  staff_id: uuidSchema.nullable(),
});

export const poReceivedPayloadSchema = z.object({
  po_id: uuidSchema,
  items: z.array(
    z.object({
      ingredient_id: uuidSchema,
      qty: z.string().regex(/^-?\d+\.\d{3}$/),
    }),
  ),
});

// ---------------------------------------------------------------------------
// Staffing
// ---------------------------------------------------------------------------

export const shiftOpenedPayloadSchema = z.object({
  shift_id: uuidSchema,
  staff_id: uuidSchema,
  at: isoDateTimeSchema.optional(),
});

export const shiftClosedPayloadSchema = z.object({
  shift_id: uuidSchema,
  staff_id: uuidSchema,
  variance: moneySchema.nullable(),
});

export const clockInPayloadSchema = z.object({
  staff_id: uuidSchema,
  at: isoDateTimeSchema,
});

export const clockOutPayloadSchema = clockInPayloadSchema;

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

export const voiceSessionStartedPayloadSchema = z.object({
  session_id: uuidSchema,
  branch_id: uuidSchema,
  locale: z.string(),
});

export const voiceCartFirstItemPayloadSchema = z.object({
  session_id: uuidSchema,
  menu_item_id: uuidSchema,
});

export const voiceCheckoutIntendedPayloadSchema = z.object({
  session_id: uuidSchema,
  cart_total: moneySchema,
});

export const voiceHandoffPayloadSchema = z.object({
  session_id: uuidSchema,
  reason: z.string(),
});

export const voiceSessionEndedPayloadSchema = z.object({
  session_id: uuidSchema,
  outcome: voiceOutcomeSchema,
  turn_count: z.number().int().nonnegative(),
  stt_confidence_avg: z.number().min(0).max(1).nullable(),
  total_latency_ms: z.number().int().nonnegative(),
});

export const eventPayloadSchemas = {
  'order.placed': orderPlacedPayloadSchema,
  'order.fired': orderFiredPayloadSchema,
  'order.item_added': orderItemAddedPayloadSchema,
  'order.item_voided': orderItemVoidedPayloadSchema,
  'order.line_bumped': orderLineBumpedPayloadSchema,
  'order.ready': orderReadyPayloadSchema,
  'order.closed': orderClosedPayloadSchema,
  'cart.updated': cartUpdatedPayloadSchema,
  'print.requested': printRequestedPayloadSchema,
  'item.sold_out': itemSoldOutPayloadSchema,
  'item.restored': itemRestoredPayloadSchema,
  'menu.published': menuPublishedPayloadSchema,
  'table.status_changed': tableStatusChangedPayloadSchema,
  'reservation.created': reservationCreatedPayloadSchema,
  'reservation.updated': reservationUpdatedPayloadSchema,
  'human_help.requested': humanHelpRequestedPayloadSchema,
  'human_help.resolved': humanHelpResolvedPayloadSchema,
  'payment.captured': paymentCapturedPayloadSchema,
  'payment.failed': paymentFailedPayloadSchema,
  'refund.issued': refundIssuedPayloadSchema,
  'inventory.deducted': inventoryDeductedPayloadSchema,
  'inventory.low_stock': inventoryLowStockPayloadSchema,
  'inventory.adjusted': inventoryAdjustedPayloadSchema,
  'po.received': poReceivedPayloadSchema,
  'shift.opened': shiftOpenedPayloadSchema,
  'shift.closed': shiftClosedPayloadSchema,
  'clock.in': clockInPayloadSchema,
  'clock.out': clockOutPayloadSchema,
  'voice.session_started': voiceSessionStartedPayloadSchema,
  'voice.cart_first_item': voiceCartFirstItemPayloadSchema,
  'voice.checkout_intended': voiceCheckoutIntendedPayloadSchema,
  'voice.handoff': voiceHandoffPayloadSchema,
  'voice.session_ended': voiceSessionEndedPayloadSchema,
} as const satisfies Record<EventType, z.ZodTypeAny>;

export type EventPayloadMap = {
  [K in EventType]: z.infer<(typeof eventPayloadSchemas)[K]>;
};

export type OrderPlacedPayload = EventPayloadMap['order.placed'];
export type OrderFiredPayload = EventPayloadMap['order.fired'];
export type OrderClosedPayload = EventPayloadMap['order.closed'];
export type ItemSoldOutPayload = EventPayloadMap['item.sold_out'];
export type PaymentCapturedPayload = EventPayloadMap['payment.captured'];
export type VoiceSessionEndedPayload = EventPayloadMap['voice.session_ended'];

/**
 * Delivery envelope. `id` is outbox_events.id and doubles as the offline replay
 * cursor (ADR-003 / ADR-006).
 */
export interface EventEnvelope<T = unknown> {
  id: number;
  type: EventType;
  branch_id: string | null;
  occurred_at: string;
  payload: T;
}

export type TypedEventEnvelope<K extends EventType> = EventEnvelope<EventPayloadMap[K]>;

export const eventEnvelopeSchema = z.object({
  id: z.number().int().nonnegative(),
  type: eventTypeSchema,
  branch_id: uuidSchema.nullable(),
  occurred_at: isoDateTimeSchema,
  payload: z.unknown(),
});

export function typedEventEnvelopeSchema<K extends EventType>(type: K) {
  return z.object({
    id: z.number().int().nonnegative(),
    type: z.literal(type),
    branch_id: uuidSchema.nullable(),
    occurred_at: isoDateTimeSchema,
    payload: eventPayloadSchemas[type],
  });
}

export function isEventType(value: string): value is EventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}
