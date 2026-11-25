/**
 * Internal surface (/i) — docs/contracts/01-rest-api.md §4.
 * Called by voice-gateway and workers with the service token; never proxied
 * publicly. The cart is the pre-order draft keyed by guest session.
 */
import { z } from 'zod';
import { localeSchema, moneySchema, uuidSchema } from './primitives.js';
import {
  cartEventLineSchema,
  cartFiltersSchema,
  cartStatusSchema,
  voiceOutcomeSchema,
} from './events.js';
import {
  createOrderResponseSchema,
  internalCartCheckoutRequestSchema,
  menuItemSchema,
  orderLineInputSchema,
  orderTotalsSchema,
} from './rest.js';
import {
  VOICE_FUNNEL_EVENT_TYPES,
  voiceToolCallRecordSchema,
  voiceToolNameSchema,
} from './voice.js';

/**
 * Cart contract, shared by the guest surface (`/g/cart*`) and the internal
 * bridge the voice gateway calls (`/i/cart*`). Durable since ADR-013: Postgres
 * is authoritative, `version` is the optimistic-concurrency token and `filters`
 * are the UI-13 allergen/dietary chips (persisted on `cart_drafts.allergy_flags`).
 */
export const cartLineSchema = cartEventLineSchema;
export type CartLine = z.infer<typeof cartLineSchema>;

export const cartSchema = z.object({
  guest_session_id: uuidSchema,
  /** Null until the first mutation creates the draft (empty cart read). */
  cart_id: uuidSchema.nullable(),
  table_id: uuidSchema.nullable(),
  version: z.number().int().nonnegative(),
  status: cartStatusSchema,
  items: z.array(cartLineSchema),
  totals: orderTotalsSchema,
  filters: cartFiltersSchema,
});
export type Cart = z.infer<typeof cartSchema>;

export const cartAddItemRequestSchema = orderLineInputSchema;
export type CartAddItemRequest = z.infer<typeof cartAddItemRequestSchema>;

export const cartPatchItemRequestSchema = z.object({
  qty: z.number().int().positive().optional(),
  notes: z.string().max(500).nullable().optional(),
  /** Stale-version guard for offline replay; omitted means "apply to latest". */
  cart_version: z.number().int().nonnegative().optional(),
});
export type CartPatchItemRequest = z.infer<typeof cartPatchItemRequestSchema>;

/** UI-13 chips: `POST /g/cart/filters` replaces the whole chip set. */
export const cartFiltersRequestSchema = cartFiltersSchema;
export type CartFiltersRequest = z.infer<typeof cartFiltersRequestSchema>;

/**
 * Checkout requires `cart_version` (ADR-013 §5): a submit that raced a cart
 * mutation gets `409 stale-cart` with the current snapshot, so offline replay is
 * safe and no tapped item is silently dropped.
 */
export const cartSubmitRequestSchema = z.object({
  cart_version: z.number().int().nonnegative(),
});
export type CartSubmitRequest = z.infer<typeof cartSubmitRequestSchema>;

export const menuSearchQuerySchema = z.object({
  q: z.string().min(1),
  filters: z.record(z.unknown()).optional(),
});
export type MenuSearchQuery = z.infer<typeof menuSearchQuerySchema>;

export const menuSearchResponseSchema = z.object({
  items: z.array(menuItemSchema),
});
export type MenuSearchResponse = z.infer<typeof menuSearchResponseSchema>;

export const menuSuggestionsQuerySchema = z.object({
  kind: z.enum(['popular']).default('popular'),
});
export type MenuSuggestionsQuery = z.infer<typeof menuSuggestionsQuerySchema>;

export const menuSuggestionsResponseSchema = menuSearchResponseSchema;
export type MenuSuggestionsResponse = z.infer<typeof menuSuggestionsResponseSchema>;

export const cartCheckoutRequestSchema = internalCartCheckoutRequestSchema;
export type CartCheckoutRequest = z.infer<typeof cartCheckoutRequestSchema>;

export const cartCheckoutResponseSchema = createOrderResponseSchema;
export type CartCheckoutResponse = z.infer<typeof cartCheckoutResponseSchema>;

// ---------------------------------------------------------------------------
// Voice session bridge (/i/voice/*) — ADR-005. The gateway has no DB access:
// the api owns `voice_sessions` / `voice_turns` and writes funnel outbox events.
// ---------------------------------------------------------------------------

export const voiceProviderOverridesSchema = z
  .object({
    stt: z.string().min(1).optional(),
    llm: z.string().min(1).optional(),
    tts: z.string().min(1).optional(),
  })
  .strict();
export type VoiceProviderOverrides = z.infer<typeof voiceProviderOverridesSchema>;

export const voiceSessionBootstrapRequestSchema = z.object({
  /** Opaque guest session token minted by `POST /g/session`. */
  guest_token: z.string().min(1),
  locale: localeSchema.optional(),
});
export type VoiceSessionBootstrapRequest = z.infer<typeof voiceSessionBootstrapRequestSchema>;

export const voiceSessionBootstrapResponseSchema = z.object({
  session_id: uuidSchema,
  org_id: uuidSchema,
  branch_id: uuidSchema,
  branch_name: z.string().min(1),
  guest_session_id: uuidSchema,
  table_id: uuidSchema.nullable(),
  locale: localeSchema,
  persona: z.object({
    name: z.string().min(1),
    avatar_url: z.string().url().nullable(),
  }),
  greeting: z.string(),
  menu_version: z.number().int().positive(),
  /** Per-branch adapter overrides; the gateway falls back to its own env. */
  providers: voiceProviderOverridesSchema,
  retention_days: z.number().int().positive(),
});
export type VoiceSessionBootstrapResponse = z.infer<typeof voiceSessionBootstrapResponseSchema>;

export const voiceMenuContextItemSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  price: moneySchema,
  dietary_tags: z.array(z.string()),
  allergens: z.array(z.string()),
  top_modifiers: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      price_delta: moneySchema,
    }),
  ),
  /** Groups with min_select > 0; the agent must ask for these before add_item. */
  required_modifier_count: z.number().int().nonnegative(),
  sold_out: z.boolean(),
});
export type VoiceMenuContextItem = z.infer<typeof voiceMenuContextItemSchema>;

export const voiceMenuContextResponseSchema = z.object({
  session_id: uuidSchema,
  branch_id: uuidSchema,
  menu_version: z.number().int().positive(),
  items: z.array(voiceMenuContextItemSchema),
});
export type VoiceMenuContextResponse = z.infer<typeof voiceMenuContextResponseSchema>;

export const voiceTurnRequestSchema = z.object({
  // Matches the `voice_turns_role_check` constraint: guest | agent.
  role: z.enum(['guest', 'agent']),
  text: z.string().min(1).max(4_000),
  intent: z.string().max(120).nullable().optional(),
  tool_calls: z.array(voiceToolCallRecordSchema).max(16).default([]),
  stt_confidence: z.number().min(0).max(1).nullable().optional(),
  latency_ms: z.record(z.number().nonnegative()).default({}),
});
export type VoiceTurnRequest = z.infer<typeof voiceTurnRequestSchema>;

export const voiceTurnResponseSchema = z.object({
  session_id: uuidSchema,
  turn_idx: z.number().int().nonnegative(),
});
export type VoiceTurnResponse = z.infer<typeof voiceTurnResponseSchema>;

/**
 * The gateway may only report the three funnel events it produces. Each variant
 * is validated here and re-validated against the event catalog before the outbox
 * insert, so a compromised gateway cannot inject arbitrary domain events.
 */
export const voiceFunnelEventRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal(VOICE_FUNNEL_EVENT_TYPES[0]), menu_item_id: uuidSchema }),
  z.object({
    type: z.literal(VOICE_FUNNEL_EVENT_TYPES[1]),
    cart_total: moneySchema,
  }),
  z.object({
    type: z.literal(VOICE_FUNNEL_EVENT_TYPES[2]),
    reason: z.string().min(1).max(500),
    table_id: uuidSchema.optional(),
  }),
]);
export type VoiceFunnelEventRequest = z.infer<typeof voiceFunnelEventRequestSchema>;

export const voiceSessionEndRequestSchema = z.object({
  outcome: voiceOutcomeSchema,
  turn_count: z.number().int().nonnegative(),
  stt_confidence_avg: z.number().min(0).max(1).nullable(),
  total_latency_ms: z.number().int().nonnegative(),
});
export type VoiceSessionEndRequest = z.infer<typeof voiceSessionEndRequestSchema>;

export const voiceSessionEndResponseSchema = z.object({
  session_id: uuidSchema,
  ended_at: z.string().datetime({ offset: true }),
});
export type VoiceSessionEndResponse = z.infer<typeof voiceSessionEndResponseSchema>;

// ---------------------------------------------------------------------------
// Guest agent surface (/g/agent/*) — the guest PWA's text fallback (UI-16) and
// quick replies (UI-11). They reuse the voice-turn contract, so a typed turn and
// a spoken turn land in the same `voice_turns` row shape.
// ---------------------------------------------------------------------------

/** `POST /g/agent/turns`; appends to the guest's **active** voice session. */
export const guestAgentTurnRequestSchema = voiceTurnRequestSchema;
export type GuestAgentTurnRequest = z.infer<typeof guestAgentTurnRequestSchema>;

export const guestAgentTurnResponseSchema = voiceTurnResponseSchema;
export type GuestAgentTurnResponse = z.infer<typeof guestAgentTurnResponseSchema>;

/** `GET /g/agent/quick-replies`; ranking comes from `MenuService.getSuggestions`. */
export const guestQuickReplySchema = z.object({
  id: uuidSchema,
  label: z.string(),
  menu_item_id: uuidSchema,
  price: moneySchema,
});
export type GuestQuickReply = z.infer<typeof guestQuickReplySchema>;

export const guestQuickRepliesResponseSchema = z.object({
  replies: z.array(guestQuickReplySchema),
});
export type GuestQuickRepliesResponse = z.infer<typeof guestQuickRepliesResponseSchema>;

/** Tool names accepted by the agent router (shared with the LLM adapter). */
export const voiceToolNameListSchema = z.array(voiceToolNameSchema);
