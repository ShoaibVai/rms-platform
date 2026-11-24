import { describe, expect, it } from 'vitest';
import {
  guestDataExportSchema,
  guestDeleteResponseSchema,
} from '../../packages/shared-types/src/index.js';

/**
 * docs/security §5 / docs/contracts/01-rest-api.md §3.1: the GDPR export and
 * erasure payloads. Samples are the wire contract; the integration test proves
 * the implementation matches them.
 */
const AT = '2026-11-24T12:00:00Z';
const GUEST = '00000000-0000-4000-8000-000000001103';
const ORG = '00000000-0000-4000-8000-000000000001';
const BRANCH = '00000000-0000-4000-8000-000000000011';
const ORDER = '00000000-0000-4000-8000-000000001304';
const ITEM = '00000000-0000-4000-8000-000000000605';
const LINE = '00000000-0000-4000-8000-000000001504';
const SESSION = '00000000-0000-4000-8000-000000001903';

const profile = {
  id: GUEST,
  org_id: ORG,
  email: 'nadia@example.com',
  phone: '+8801733333333',
  full_name: 'Nadia Islam',
  segment: 'new' as const,
  total_visits: 1,
  total_spend: '1196.00',
  last_visit_at: AT,
  notes: null,
  consent_contact: true,
  created_at: AT,
  loyalty: { points: 40, tier: 'bronze' as const },
};

const exportSample = {
  format: 'rms.guest.export.v1' as const,
  generated_at: AT,
  guest: profile,
  orders: [
    {
      id: ORDER,
      order_no: 'B1-0003',
      branch_id: BRANCH,
      channel: 'qr' as const,
      status: 'closed',
      currency: 'BDT' as const,
      subtotal: '1040.00',
      tax: '52.00',
      service_charge: '104.00',
      discount: '0.00',
      total: '1196.00',
      allergy_flags: ['peanuts'],
      placed_at: AT,
      closed_at: AT,
      items: [
        {
          line_id: LINE,
          menu_item_id: ITEM,
          name: 'Mutton Biryani',
          qty: 2,
          unit_price: '520.00',
          status: 'served',
          station: 'grill',
          notes: 'no onion',
        },
      ],
    },
  ],
  reservations: [
    {
      id: SESSION,
      branch_id: BRANCH,
      slot: AT,
      party_size: 4,
      status: 'confirmed',
      source: 'phone',
    },
  ],
  loyalty: {
    account: { points: 40, tier: 'bronze' as const },
    transactions: [{ id: '9001', delta: 40, reason: 'visit', created_at: AT }],
  },
  voice_sessions: [
    {
      session_id: SESSION,
      branch_id: BRANCH,
      locale: 'en' as const,
      started_at: AT,
      ended_at: AT,
      outcome: 'handoff',
      turns: [
        { turn_idx: 0, role: 'guest' as const, text: 'I want biryani', occurred_at: AT },
        { turn_idx: 1, role: 'agent' as const, text: 'How spicy?', occurred_at: AT },
      ],
    },
  ],
};

describe('guest data-rights contracts', () => {
  it('parses a full guest export', () => {
    expect(guestDataExportSchema.safeParse(exportSample).success).toBe(true);
  });

  it('rejects a non-versioned export and float money', () => {
    expect(guestDataExportSchema.safeParse({ ...exportSample, format: 'v1' }).success).toBe(false);
    expect(
      guestDataExportSchema.safeParse({
        ...exportSample,
        orders: [{ ...exportSample.orders[0], total: 1196 }],
      }).success,
    ).toBe(false);
  });

  it('parses the erasure acknowledgement', () => {
    const response = {
      guest_id: GUEST,
      deleted_at: AT,
      anonymized_orders: 1,
      purged_transcripts: 2,
    };
    expect(guestDeleteResponseSchema.safeParse(response).success).toBe(true);
    expect(
      guestDeleteResponseSchema.safeParse({ ...response, purged_transcripts: -1 }).success,
    ).toBe(false);
  });
});
