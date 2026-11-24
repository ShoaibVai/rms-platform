/**
 * Voice channel contracts — ADR-005, docs/architecture/04-voice-pipeline.md.
 *
 * One WebSocket per session: binary PCM16 frames up, JSON frames down. The
 * gateway is a separate process with no database access; these schemas are the
 * only wire definition shared by the gateway, the guest PWA and the api's
 * internal surface.
 */
import { z } from 'zod';
import { localeSchema, moneySchema, uuidSchema } from './primitives.js';

/** Where nginx proxies the voice stream (`infra/nginx/nginx.conf`). */
export const VOICE_STREAM_PATH = '/voice/stream';

export const VOICE_FSM_STATES = [
  'idle',
  'listening',
  'transcribing',
  'thinking',
  'toolcall',
  'speaking',
  'error',
  'handoff',
  'closed',
] as const;
export const voiceFsmStateSchema = z.enum(VOICE_FSM_STATES);
export type VoiceFsmState = z.infer<typeof voiceFsmStateSchema>;

export const VOICE_TOOL_NAMES = [
  // Legacy names remain accepted for recorded turns and older clients.
  'search_menu',
  'add_item',
  'remove_item',
  'set_modifier',
  'set_allergy_filter',
  'checkout',
  // Shared AI brain (ADR-012).
  'browseOrHighlightMenu',
  'upsertCartItem',
  'removeCartItem',
  'setDietaryAllergies',
  'submitOrderToKitchen',
  'escalateToHuman',
  'getCart',
  'checkAvailability',
  'suggestItems',
] as const;
export const voiceToolNameSchema = z.enum(VOICE_TOOL_NAMES);
export type VoiceToolName = z.infer<typeof voiceToolNameSchema>;

/** Guardrails from docs/architecture/04-voice-pipeline.md §3.3. */
export const VOICE_MAX_TOOL_CALLS_PER_TURN = 4;
export const VOICE_TURN_TIMEOUT_MS = 12_000;
export const VOICE_MAX_CONSECUTIVE_FAILURES = 3;
export const VOICE_SESSION_TTL_SECONDS = 30 * 60;
export const VOICE_DEFAULT_RETENTION_DAYS = 30;
export const VOICE_SAMPLE_RATE_HZ = 16_000;

/** Funnel events the gateway may report through the internal surface (MGT-18). */
export const VOICE_FUNNEL_EVENT_TYPES = [
  'voice.cart_first_item',
  'voice.checkout_intended',
  'voice.handoff',
] as const;

export const voiceToolCallRecordSchema = z.object({
  name: voiceToolNameSchema,
  arguments: z.record(z.unknown()).default({}),
  result: z.unknown().optional(),
  error: z.string().optional(),
});
export type VoiceToolCallRecord = z.infer<typeof voiceToolCallRecordSchema>;

// ---------------------------------------------------------------------------
// Client → gateway frames (JSON; binary frames are raw PCM16)
// ---------------------------------------------------------------------------

export const voiceClientFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('audio.start'),
    sample_rate: z.number().int().positive().default(VOICE_SAMPLE_RATE_HZ),
  }),
  z.object({ type: z.literal('audio.end') }),
  z.object({ type: z.literal('turn.end') }),
  z.object({ type: z.literal('barge_in') }),
  z.object({ type: z.literal('text.input'), text: z.string().min(1).max(1_000) }),
  /** UI-13: the allergy chips write straight to the server-side cart filters. */
  z.object({
    type: z.literal('filters.set'),
    allergens: z.array(z.string().min(1).max(80)).max(20),
  }),
  /** Deterministic checkout button; bypasses the LLM. */
  z.object({ type: z.literal('checkout') }),
  z.object({ type: z.literal('session.close') }),
]);
export type VoiceClientFrame = z.infer<typeof voiceClientFrameSchema>;

// ---------------------------------------------------------------------------
// Gateway → client frames
// ---------------------------------------------------------------------------

export const voicePersonaSchema = z.object({
  name: z.string().min(1),
  avatar_url: z.string().url().nullable(),
});
export type VoicePersona = z.infer<typeof voicePersonaSchema>;

export const voiceServerFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session.ready'),
    session_id: uuidSchema,
    branch_id: uuidSchema,
    table_id: uuidSchema.nullable(),
    locale: localeSchema,
    persona: voicePersonaSchema,
    greeting: z.string(),
    menu_version: z.number().int().positive(),
    /** Effective adapters; a `fake` TTS must not be played as audio. */
    providers: z
      .object({
        stt: z.string(),
        llm: z.string(),
        tts: z.string(),
      })
      .optional(),
  }),
  z.object({ type: z.literal('agent.state'), state: voiceFsmStateSchema }),
  z.object({
    type: z.literal('transcript.partial'),
    text: z.string(),
    confidence: z.number().min(0).max(1).nullable(),
  }),
  z.object({
    type: z.literal('transcript.final'),
    text: z.string(),
    confidence: z.number().min(0).max(1).nullable(),
  }),
  z.object({ type: z.literal('cart.delta'), cart: z.unknown() }),
  z.object({
    type: z.literal('order.created'),
    order: z.object({
      id: uuidSchema,
      order_no: z.string(),
      total: moneySchema,
    }),
  }),
  z.object({
    type: z.literal('menu.item_sold_out'),
    menu_item_id: uuidSchema,
    name: z.string(),
    suggestions: z.array(uuidSchema),
  }),
  /** UI-09: explicit scroll/highlight driven by browseOrHighlightMenu. */
  z.object({
    type: z.literal('menu.highlight'),
    item_ids: z.array(uuidSchema).max(40),
    scroll: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('tts.audio'),
    seq: z.number().int().nonnegative(),
    audio_base64: z.string(),
    final: z.boolean(),
  }),
  z.object({ type: z.literal('handoff'), reason: z.string() }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
    retryable: z.boolean().default(false),
  }),
]);
export type VoiceServerFrame = z.infer<typeof voiceServerFrameSchema>;
