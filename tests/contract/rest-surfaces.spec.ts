import { describe, expect, it } from 'vitest';
import {
  approvalSchema,
  branchSchema,
  cartSchema,
  channelPayloadSchemas,
  guestAgentTurnRequestSchema,
  guestQuickRepliesResponseSchema,
  inventoryAdjustRequestSchema,
  kdsReprintResponseSchema,
  kdsTicketSchema,
  orderDetailSchema,
  paymentInitRequestSchema,
  printJobsResponseSchema,
  realtimeMessageSchema,
  staffInviteRequestSchema,
  staffInviteResponseSchema,
  stateResyncSchema,
  webhookAckSchema,
  type KpiTick,
} from '../../packages/shared-types/src/index.js';
import { EVENT_SAMPLES } from './fixtures/event-samples.js';

const BRANCH = '00000000-0000-4000-8000-000000000001';
const ORDER = '00000000-0000-4000-8000-000000000002';
const TABLE = '00000000-0000-4000-8000-000000000003';
const LINE = '00000000-0000-4000-8000-000000000004';
const ITEM = '00000000-0000-4000-8000-000000000005';
const STAFF = '00000000-0000-4000-8000-000000000007';
const AT = '2026-11-22T12:33:41Z';

describe('REST surface contracts', () => {
  it('parses a guest order detail with items, totals and timeline', () => {
    const order = {
      id: ORDER,
      order_no: 'T12-0034',
      status: 'placed',
      channel: 'qr',
      estimated_prep_min: 18,
      total: '1120.00',
      currency: 'BDT',
      placed_at: AT,
      table: { id: TABLE, label: 'T12' },
      items: [
        {
          line_id: LINE,
          menu_item_id: ITEM,
          name: 'Beef Biryani',
          qty: 2,
          unit_price: '480.00',
          status: 'pending',
          station: 'grill',
          notes: 'one without onion',
          allergy_callout: 'PEANUT ALLERGY — GUEST 1',
          modifiers: [{ id: ITEM, name: 'Medium', price_delta: '0.00' }],
        },
      ],
      totals: {
        subtotal: '960.00',
        tax: '48.00',
        service_charge: '96.00',
        discount: '0.00',
        total: '1104.00',
      },
      allergy_flags: ['peanuts'],
      timeline: [
        { event_type: 'placed', actor_type: 'guest', occurred_at: AT, payload: { channel: 'qr' } },
      ],
      order_events_cursor: 481_500,
    };

    expect(orderDetailSchema.safeParse(order).success).toBe(true);
    expect(orderDetailSchema.safeParse({ ...order, total: 1120 }).success).toBe(false);
  });

  it('parses payment init and admin branch payloads', () => {
    expect(paymentInitRequestSchema.safeParse({ method: 'upi_qr', split: false }).success).toBe(
      true,
    );
    expect(paymentInitRequestSchema.safeParse({ method: 'cash' }).success).toBe(false);

    const branch = {
      id: BRANCH,
      org_id: '00000000-0000-4000-8000-000000000010',
      code: 'branch-2',
      name: 'RMS Demo — Dhanmondi',
      locale: 'bn',
      timezone: 'Asia/Dhaka',
      tax_rate: '5.00',
      service_charge_rate: '10.00',
      voice_persona_name: 'Sabu',
      voice_persona_avatar_url: 'https://cdn.rms.example/personas/sabu.png',
      voice_config: { stt: 'deepgram', tts: 'elevenlabs' },
      menu_version: 42,
      address: { city: 'Dhaka' },
      is_active: true,
    };
    expect(branchSchema.safeParse(branch).success).toBe(true);
  });

  it('parses KDS tickets, approvals and inventory adjustments', () => {
    const ticket = {
      order_id: ORDER,
      order_no: 'T12-0034',
      table_label: 'T12',
      channel: 'qr',
      fired_at: AT,
      items: [
        {
          line_id: LINE,
          name: 'Beef Biryani',
          qty: 2,
          station: 'grill',
          notes: 'one without onion',
          allergy_callout: 'PEANUT ALLERGY — GUEST 1',
          status: 'fired',
        },
      ],
      allergy_flags: ['peanuts'],
    };
    expect(kdsTicketSchema.safeParse(ticket).success).toBe(true);

    expect(
      approvalSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000020',
        branch_id: BRANCH,
        order_id: ORDER,
        requested_by: STAFF,
        approved_by: null,
        action: 'void_item',
        payload: { reason: 'guest changed mind' },
        status: 'pending',
        created_at: AT,
        decided_at: null,
      }).success,
    ).toBe(true);

    expect(
      inventoryAdjustRequestSchema.safeParse({
        ingredient_id: ITEM,
        delta: '-1.500',
        reason: 'waste',
      }).success,
    ).toBe(true);
  });

  it('parses webhook acknowledgements', () => {
    expect(webhookAckSchema.safeParse({ received: true, duplicate: false }).success).toBe(true);
    expect(webhookAckSchema.safeParse({ received: true }).success).toBe(false);
  });

  it('parses a staff invitation request and one-time response', () => {
    const request = {
      email: 'new.waiter@example.com',
      full_name: 'New Waiter',
      branch_ids: [BRANCH],
      role_id: STAFF,
    };
    expect(staffInviteRequestSchema.safeParse(request).success).toBe(true);
    expect(staffInviteRequestSchema.safeParse({ ...request, branch_ids: [] }).success).toBe(false);

    const response = {
      staff: {
        id: STAFF,
        email: request.email,
        full_name: request.full_name,
        roles: [{ id: STAFF, key: 'waiter' }],
      },
      temporary_password: 'one-time-password-123',
    };
    expect(staffInviteResponseSchema.safeParse(response).success).toBe(true);
    expect(
      staffInviteResponseSchema.safeParse({ ...response, temporary_password: 'short' }).success,
    ).toBe(false);
  });

  it('parses the durable cart, print ledger and guest agent contracts', () => {
    const cart = {
      guest_session_id: '00000000-0000-4000-8000-000000000017',
      cart_id: '00000000-0000-4000-8000-000000000016',
      table_id: TABLE,
      version: 3,
      status: 'open',
      items: [
        {
          line_id: LINE,
          menu_item_id: ITEM,
          name: 'Beef Biryani',
          qty: 2,
          unit_price: '480.00',
          modifiers: [{ id: ITEM, name: 'Extra raita', price_delta: '40.00' }],
          notes: null,
        },
      ],
      totals: {
        subtotal: '960.00',
        tax: '48.00',
        service_charge: '96.00',
        discount: '0.00',
        total: '1104.00',
      },
      filters: { allergens: ['peanuts'] },
    };
    expect(cartSchema.safeParse(cart).success).toBe(true);
    // `version` is the optimistic-concurrency token: never a string.
    expect(cartSchema.safeParse({ ...cart, version: '3' }).success).toBe(false);

    expect(
      printJobsResponseSchema.safeParse({
        branch_id: BRANCH,
        jobs: [
          {
            id: '00000000-0000-4000-8000-000000000018',
            branch_id: BRANCH,
            order_id: ORDER,
            kind: 'kot_reprint',
            station: 'grill',
            status: 'queued',
            attempts: 0,
            printer_target: null,
            requested_by: STAFF,
            last_error: null,
            created_at: AT,
            printed_at: null,
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      kdsReprintResponseSchema.safeParse({
        order_id: ORDER,
        status: 'queued',
        print_job_id: '00000000-0000-4000-8000-000000000018',
      }).success,
    ).toBe(true);

    expect(
      guestQuickRepliesResponseSchema.safeParse({
        replies: [{ id: ITEM, label: 'Beef Biryani', menu_item_id: ITEM, price: '480.00' }],
      }).success,
    ).toBe(true);

    expect(
      guestAgentTurnRequestSchema.safeParse({ role: 'guest', text: 'one biryani' }).success,
    ).toBe(true);
    expect(guestAgentTurnRequestSchema.safeParse({ role: 'guest', text: '' }).success).toBe(false);
  });
});

describe('realtime channel contracts', () => {
  const KPI: KpiTick = {
    covers_today: 142,
    avg_ticket: '980.00',
    open_tables: 6,
    kds_load: { grill: 4, fry: 2, cold: 1 },
    sales_today: '139160.00',
  };

  it('parses every documented channel payload', () => {
    const samples: Record<string, unknown> = {
      ...EVENT_SAMPLES,
      'kpi.tick': KPI,
    };

    for (const [type, schema] of Object.entries(channelPayloadSchemas)) {
      const result = schema.safeParse(samples[type]);
      expect(result.success, `${type}: ${!result.success ? result.error.message : ''}`).toBe(true);
    }
  });

  it('accepts kpi.tick and state.resync messages', () => {
    const envelope = {
      id: 9_001,
      type: 'kpi.tick',
      branch_id: BRANCH,
      occurred_at: AT,
      payload: KPI,
    };
    expect(realtimeMessageSchema.safeParse(envelope).success).toBe(true);
    expect(
      realtimeMessageSchema.safeParse({
        type: 'state.resync',
        reason: 'lagging',
        last_event_id: 4_500,
      }).success,
    ).toBe(true);
    expect(
      stateResyncSchema.safeParse({ type: 'state.resync', reason: 'lagging', last_event_id: 1 })
        .success,
    ).toBe(true);
  });

  it('rejects an unknown realtime type', () => {
    expect(
      realtimeMessageSchema.safeParse({
        id: 1,
        type: 'order.exploded',
        branch_id: BRANCH,
        occurred_at: AT,
        payload: {},
      }).success,
    ).toBe(false);
  });
});
