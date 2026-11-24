import { describe, expect, it } from 'vitest';
import {
  VOICE_MAX_CONSECUTIVE_FAILURES,
  VOICE_MAX_TOOL_CALLS_PER_TURN,
  VOICE_TURN_TIMEOUT_MS,
  voiceClientFrameSchema,
  voiceFunnelEventRequestSchema,
  voiceMenuContextResponseSchema,
  voiceServerFrameSchema,
  voiceSessionBootstrapResponseSchema,
  voiceSessionEndRequestSchema,
  voiceTurnRequestSchema,
} from '../../packages/shared-types/src/index.js';

const SESSION_ID = '00000000-0000-4000-8000-000000000101';
const BRANCH_ID = '00000000-0000-4000-8000-000000000011';
const ORG_ID = '00000000-0000-4000-8000-000000000001';
const ITEM_ID = '00000000-0000-4000-8000-000000000201';
const MODIFIER_ID = '00000000-0000-4000-8000-000000000301';

describe('voice channel contract', () => {
  it('parses the bootstrap response and requires a retention policy', () => {
    const sample = {
      session_id: SESSION_ID,
      org_id: ORG_ID,
      branch_id: BRANCH_ID,
      branch_name: 'Demo Branch',
      guest_session_id: '00000000-0000-4000-8000-000000000401',
      table_id: null,
      locale: 'en',
      persona: { name: 'Aria', avatar_url: null },
      greeting: 'Welcome! What can I get you?',
      menu_version: 3,
      providers: { stt: 'deepgram' },
      retention_days: 30,
    };
    expect(voiceSessionBootstrapResponseSchema.safeParse(sample).success).toBe(true);
    expect(
      voiceSessionBootstrapResponseSchema.safeParse({ ...sample, retention_days: 0 }).success,
    ).toBe(false);
  });

  it('parses a compact menu context with decimal-string prices', () => {
    const sample = {
      session_id: SESSION_ID,
      branch_id: BRANCH_ID,
      menu_version: 3,
      items: [
        {
          id: ITEM_ID,
          name: 'Chicken Biryani',
          price: '640.00',
          dietary_tags: ['halal'],
          allergens: ['dairy'],
          top_modifiers: [{ id: MODIFIER_ID, name: 'Extra raita', price_delta: '40.00' }],
          required_modifier_count: 1,
          sold_out: false,
        },
      ],
    };
    expect(voiceMenuContextResponseSchema.safeParse(sample).success).toBe(true);
    const bad = { ...sample, items: [{ ...sample.items[0], price: 640 }] };
    expect(voiceMenuContextResponseSchema.safeParse(bad).success).toBe(false);
  });

  it('validates turn tool-call records and rejects unknown tools', () => {
    const turn = {
      role: 'agent',
      text: 'Added two chicken biryanis.',
      intent: 'add_item',
      tool_calls: [
        {
          name: 'add_item',
          arguments: { itemId: ITEM_ID, qty: 2 },
          result: { line_id: '00000000-0000-4000-8000-000000000501' },
        },
      ],
      stt_confidence: 0.94,
      latency_ms: { stt: 210, llm: 480, tts: 190 },
    };
    expect(voiceTurnRequestSchema.safeParse(turn).success).toBe(true);
    expect(
      voiceTurnRequestSchema.safeParse({
        ...turn,
        tool_calls: [{ name: 'transfer_money', arguments: {} }],
      }).success,
    ).toBe(false);
  });

  it('only accepts the three gateway-produced funnel events', () => {
    expect(
      voiceFunnelEventRequestSchema.safeParse({
        type: 'voice.cart_first_item',
        menu_item_id: ITEM_ID,
      }).success,
    ).toBe(true);
    expect(
      voiceFunnelEventRequestSchema.safeParse({
        type: 'voice.checkout_intended',
        cart_total: '1120.00',
      }).success,
    ).toBe(true);
    expect(
      voiceFunnelEventRequestSchema.safeParse({
        type: 'voice.handoff',
        reason: 'allergen question',
      }).success,
    ).toBe(true);
    expect(
      voiceFunnelEventRequestSchema.safeParse({ type: 'payment.captured', amount: '1.00' }).success,
    ).toBe(false);
  });

  it('parses the session-end payload', () => {
    expect(
      voiceSessionEndRequestSchema.safeParse({
        outcome: 'converted',
        turn_count: 6,
        stt_confidence_avg: 0.91,
        total_latency_ms: 8_400,
      }).success,
    ).toBe(true);
    expect(
      voiceSessionEndRequestSchema.safeParse({
        outcome: 'converted',
        turn_count: -1,
        stt_confidence_avg: 0.91,
        total_latency_ms: 8_400,
      }).success,
    ).toBe(false);
  });

  it('parses WS frames in both directions and rejects malformed ones', () => {
    expect(voiceClientFrameSchema.safeParse({ type: 'turn.end' }).success).toBe(true);
    expect(voiceClientFrameSchema.safeParse({ type: 'text.input', text: 'hello' }).success).toBe(
      true,
    );
    expect(voiceClientFrameSchema.safeParse({ type: 'audio.start' }).success).toBe(true);
    expect(voiceClientFrameSchema.safeParse({ type: 'teleport' }).success).toBe(false);

    expect(
      voiceServerFrameSchema.safeParse({
        type: 'session.ready',
        session_id: SESSION_ID,
        branch_id: BRANCH_ID,
        table_id: null,
        locale: 'en',
        persona: { name: 'Aria', avatar_url: null },
        greeting: 'Welcome!',
        menu_version: 3,
      }).success,
    ).toBe(true);
    expect(
      voiceServerFrameSchema.safeParse({
        type: 'menu.highlight',
        item_ids: [ITEM_ID],
        scroll: true,
      }).success,
    ).toBe(true);
    expect(
      voiceServerFrameSchema.safeParse({
        type: 'agent.state',
        state: 'teleporting',
      }).success,
    ).toBe(false);
  });

  it('publishes the guardrail constants from the contract package', () => {
    expect(VOICE_MAX_TOOL_CALLS_PER_TURN).toBe(4);
    expect(VOICE_TURN_TIMEOUT_MS).toBe(12_000);
    expect(VOICE_MAX_CONSECUTIVE_FAILURES).toBe(3);
  });
});
