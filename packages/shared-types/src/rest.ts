/**
 * REST contracts — mirrors docs/contracts/01-rest-api.md.
 * Server DTOs are class-validator at the edge; these zod schemas are the client
 * and contract-test mirror (a parity test keeps them aligned).
 */
import { z } from 'zod';
import {
  currencySchema,
  i18nTextSchema,
  isoDateTimeSchema,
  localeSchema,
  moneySchema,
  uuidSchema,
} from './primitives.js';
import {
  ORDER_CHANNELS,
  orderChannelSchema,
  orderItemStatusSchema,
  orderStatusSchema,
  paymentMethodSchema,
  prepStationSchema,
} from './events.js';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** RFC 9457 problem+json. Guest errors must not leak tenant data. */
export const problemDetailsSchema = z.object({
  type: z.string().url(),
  title: z.string(),
  status: z.number().int().min(400).max(599),
  detail: z.string().optional(),
  instance: z.string().optional(),
  support_url: z.string().url().optional(),
});
export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

/** Sold-out conflict, UI-18: 409 + suggestions[] + the offending order lines. */
export const soldOutProblemSchema = problemDetailsSchema.extend({
  status: z.literal(409),
  suggestions: z.array(uuidSchema),
  /**
   * `line_id`s (client/cart line references) of every unavailable line in the
   * submitted order, so the guest PWA can strike exactly those rows. Empty when
   * the client did not send line references.
   */
  sold_out_line_ids: z.array(z.string()).default([]),
});

// ---------------------------------------------------------------------------
// Guest surface (/g)
// ---------------------------------------------------------------------------

export const guestSessionRequestSchema = z.object({
  qr_token: z.string().min(1),
});
export type GuestSessionRequest = z.infer<typeof guestSessionRequestSchema>;

export const guestSessionResponseSchema = z.object({
  session_token: z.string().min(1),
  branch: z.object({
    id: uuidSchema,
    code: z.string(),
    name: z.string(),
    locale: localeSchema,
    currency: currencySchema,
    timezone: z.string(),
  }),
  table: z.object({
    id: uuidSchema,
    label: z.string(),
  }),
  locale: localeSchema,
});
export type GuestSessionResponse = z.infer<typeof guestSessionResponseSchema>;

/** CUS-03: in-waiting panel (WiFi, rewards) configured in admin settings. */
export const guestBranchInfoSchema = z.object({
  wifi_ssid: z.string().nullable(),
  wifi_password: z.string().nullable(),
  rewards_note: z.string().nullable(),
  games_enabled: z.boolean(),
  persona_name: z.string().nullable(),
  persona_avatar_url: z.string().url().nullable(),
  greeting: z.string().nullable(),
});
export type GuestBranchInfo = z.infer<typeof guestBranchInfoSchema>;

export const menuItemSchema = z.object({
  id: uuidSchema,
  category_id: uuidSchema,
  slug: z.string(),
  name: i18nTextSchema,
  description: i18nTextSchema,
  image_url: z.string().url().nullable(),
  price: moneySchema,
  dietary_tags: z.array(z.string()),
  allergens: z.array(z.string()),
  prep_station: prepStationSchema,
  is_available: z.boolean(),
});
export type MenuItem = z.infer<typeof menuItemSchema>;

export const menuResponseSchema = z.object({
  branch_id: uuidSchema,
  menu_version: z.number().int().positive(),
  categories: z.array(
    z.object({
      id: uuidSchema,
      name: i18nTextSchema,
      parent_id: uuidSchema.nullable(),
      sort: z.number().int(),
    }),
  ),
  items: z.array(menuItemSchema),
  etag: z.string(),
});
export type MenuResponse = z.infer<typeof menuResponseSchema>;

export const orderLineInputSchema = z.object({
  /**
   * Client-side line reference (the durable cart line, or the offline PWA's
   * local line). Echoed back in `sold_out_line_ids` so the client can mark the
   * exact line instead of the whole order (UI-18).
   */
  line_id: uuidSchema.optional(),
  menu_item_id: uuidSchema,
  qty: z.number().int().positive(),
  modifier_ids: z.array(uuidSchema).default([]),
  notes: z.string().max(500).nullable().optional(),
});
export type OrderLineInput = z.infer<typeof orderLineInputSchema>;

export const createOrderRequestSchema = z.object({
  items: z.array(orderLineInputSchema).min(1),
  allergy_flags: z.array(z.string()).default([]),
});
export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;

export const orderSummarySchema = z.object({
  id: uuidSchema,
  order_no: z.string(),
  status: orderStatusSchema,
  channel: orderChannelSchema,
  estimated_prep_min: z.number().int().nonnegative().nullable(),
  total: moneySchema,
  currency: currencySchema,
  placed_at: isoDateTimeSchema.nullable(),
});
export type OrderSummary = z.infer<typeof orderSummarySchema>;

export const createOrderResponseSchema = z.object({
  order: orderSummarySchema,
  order_events_cursor: z.number().int().nonnegative(),
});
export type CreateOrderResponse = z.infer<typeof createOrderResponseSchema>;

export const orderTotalsSchema = z.object({
  subtotal: moneySchema,
  tax: moneySchema,
  service_charge: moneySchema,
  discount: moneySchema,
  total: moneySchema,
});
export type OrderTotals = z.infer<typeof orderTotalsSchema>;

export const orderItemLineSchema = z.object({
  line_id: uuidSchema,
  menu_item_id: uuidSchema,
  name: z.string(),
  qty: z.number().int().positive(),
  unit_price: moneySchema,
  status: orderItemStatusSchema,
  station: prepStationSchema,
  notes: z.string().nullable(),
  allergy_callout: z.string().nullable(),
  modifiers: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      price_delta: moneySchema,
    }),
  ),
});
export type OrderItemLine = z.infer<typeof orderItemLineSchema>;

export const orderTimelineEntrySchema = z.object({
  event_type: z.string(),
  actor_type: z.enum(['guest', 'staff', 'system', 'voice_agent']),
  occurred_at: isoDateTimeSchema,
  payload: z.record(z.unknown()).optional(),
});
export type OrderTimelineEntry = z.infer<typeof orderTimelineEntrySchema>;

export const orderDetailSchema = orderSummarySchema.extend({
  table: z.object({ id: uuidSchema, label: z.string() }).nullable(),
  items: z.array(orderItemLineSchema),
  totals: orderTotalsSchema,
  allergy_flags: z.array(z.string()),
  timeline: z.array(orderTimelineEntrySchema),
  order_events_cursor: z.number().int().nonnegative(),
});
export type OrderDetail = z.infer<typeof orderDetailSchema>;

/** Same body as create; used by POST /g/orders/{id}/items. */
export const addOrderItemsRequestSchema = createOrderRequestSchema;
export type AddOrderItemsRequest = z.infer<typeof addOrderItemsRequestSchema>;

export const humanHelpRequestSchema = z.object({
  reason: z.string().max(500).optional(),
});
export type HumanHelpRequest = z.infer<typeof humanHelpRequestSchema>;

export const humanHelpResponseSchema = z.object({
  request_id: uuidSchema,
  status: z.enum(['requested', 'acknowledged', 'resolved']),
  requested_at: isoDateTimeSchema,
});
export type HumanHelpResponse = z.infer<typeof humanHelpResponseSchema>;

// ---- Payment (CUS-04) ------------------------------------------------------
export const paymentSelectionSchema = z.enum(['card', 'upi_qr', 'wallet']);

export const paymentInitRequestSchema = z.object({
  method: paymentSelectionSchema,
  split: z.boolean().default(false),
  tip_amount: moneySchema.optional(),
});
export type PaymentInitRequest = z.infer<typeof paymentInitRequestSchema>;

export const paymentInitResponseSchema = z.object({
  payment_id: uuidSchema,
  gateway_session_url: z.string().url().nullable(),
  qr_payload: z.string().nullable(),
});
export type PaymentInitResponse = z.infer<typeof paymentInitResponseSchema>;

export const billSplitPartSchema = z.object({
  label: z.string().min(1),
  amount: moneySchema,
  item_line_ids: z.array(uuidSchema).default([]),
});
export type BillSplitPart = z.infer<typeof billSplitPartSchema>;

export const paymentSplitRequestSchema = z.object({
  parts: z.array(billSplitPartSchema).min(2),
});
export type PaymentSplitRequest = z.infer<typeof paymentSplitRequestSchema>;

export const paymentSplitResponseSchema = z.object({
  parts: z.array(
    z.object({
      label: z.string(),
      payment_id: uuidSchema,
      amount: moneySchema,
    }),
  ),
});
export type PaymentSplitResponse = z.infer<typeof paymentSplitResponseSchema>;

export const cashClaimRequestSchema = z.object({
  note: z.string().max(500).optional(),
});
export type CashClaimRequest = z.infer<typeof cashClaimRequestSchema>;

export const tipRequestSchema = z.object({
  payment_id: uuidSchema,
  amount: moneySchema,
});
export type TipRequest = z.infer<typeof tipRequestSchema>;

// ---- Merchant QR payment (A.2, CUS-04) - no gateway ------------------------
/** The restaurant uploads its own bKash/Nagad/bank QR; the guest scans and claims. */
export const paymentQrMethodSchema = z.object({
  id: uuidSchema,
  label: z.string(),
  account_name: z.string().nullable(),
  account_number: z.string().nullable(),
  note: z.string().nullable(),
  qr_image: z.string().min(1),
});
export type PaymentQrMethod = z.infer<typeof paymentQrMethodSchema>;

export const paymentQrOptionsResponseSchema = z.object({
  order_id: uuidSchema,
  amount: moneySchema,
  currency: currencySchema,
  reference: z.string(),
  methods: z.array(paymentQrMethodSchema),
});
export type PaymentQrOptionsResponse = z.infer<typeof paymentQrOptionsResponseSchema>;

export const paymentQrClaimRequestSchema = z.object({
  method_id: uuidSchema,
  /** Equal-split share; defaults to the whole outstanding amount. */
  amount: moneySchema.optional(),
  tip_amount: moneySchema.optional(),
  customer_reference: z.string().max(120).optional(),
});
export type PaymentQrClaimRequest = z.infer<typeof paymentQrClaimRequestSchema>;

export const paymentQrClaimResponseSchema = z.object({
  payment_id: uuidSchema,
  status: z.literal('pending'),
  amount: moneySchema,
  tip_amount: moneySchema,
});
export type PaymentQrClaimResponse = z.infer<typeof paymentQrClaimResponseSchema>;

export const receiptPaymentSchema = z.object({
  payment_id: uuidSchema,
  provider: z.string(),
  method: paymentMethodSchema,
  amount: moneySchema,
  tip_amount: moneySchema,
  status: z.enum(['pending', 'authorized', 'captured', 'failed', 'refunded']),
  captured_at: isoDateTimeSchema.nullable(),
});

export const receiptResponseSchema = z.object({
  order_id: uuidSchema,
  order_no: z.string(),
  receipt_url: z.string().url(),
  totals: orderTotalsSchema,
  payments: z.array(receiptPaymentSchema),
});
export type ReceiptResponse = z.infer<typeof receiptResponseSchema>;

// ---- Post-visit (CUS-05, CUS-07) ------------------------------------------
export const reviewTokenResponseSchema = z.object({
  token: z.string().min(1),
  expires_at: isoDateTimeSchema,
});
export type ReviewTokenResponse = z.infer<typeof reviewTokenResponseSchema>;

export const loyaltyLookupResponseSchema = z.object({
  guest_id: uuidSchema,
  points: z.number().int().nonnegative(),
  tier: z.enum(['bronze', 'silver', 'gold']),
});
export type LoyaltyLookupResponse = z.infer<typeof loyaltyLookupResponseSchema>;

// ---- Post-visit reviews (CUS-05, MGT-13, UI-38) ---------------------------
export const reviewCreateRequestSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(2_000).optional(),
});
export type ReviewCreateRequest = z.infer<typeof reviewCreateRequestSchema>;

export const reviewSchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  order_id: uuidSchema.nullable(),
  order_no: z.string().nullable(),
  guest_id: uuidSchema.nullable(),
  guest_name: z.string().nullable(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().nullable(),
  channel: z.enum(['in_app', 'google', 'yelp', 'tripadvisor']),
  status: z.enum(['new', 'replied', 'recovered', 'closed']),
  recovery_note: z.string().nullable(),
  created_at: isoDateTimeSchema,
});
export type Review = z.infer<typeof reviewSchema>;

export const reviewUpdateRequestSchema = z.object({
  status: z.enum(['new', 'replied', 'recovered', 'closed']).optional(),
  recovery_note: z.string().max(2_000).nullable().optional(),
});
export type ReviewUpdateRequest = z.infer<typeof reviewUpdateRequestSchema>;

// ---------------------------------------------------------------------------
// Internal surface (/i)
// ---------------------------------------------------------------------------

export const internalCartCheckoutRequestSchema = z.object({
  guest_session_id: uuidSchema,
  /**
   * ADR-013 §5: the draft version the caller last applied. The server cart is
   * authoritative, so the item list and allergy flags are read from
   * `cart_drafts`/`cart_items`, never from the request body.
   */
  cart_version: z.number().int().nonnegative(),
});
export type InternalCartCheckoutRequest = z.infer<typeof internalCartCheckoutRequestSchema>;

// ---------------------------------------------------------------------------
// Request headers
// ---------------------------------------------------------------------------

export const idempotencyKeySchema = z.string().uuid();
export const lastEventIdSchema = z.coerce.number().int().nonnegative();

/** Re-exported for convenience at the REST boundary. */
export { ORDER_CHANNELS };
