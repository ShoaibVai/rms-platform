import { describe, expect, it } from 'vitest';
import type { CartUpdatedPayload, EventEnvelope } from '@rms/shared-types';
import { cartUpdateFromEnvelope } from './subscriber.js';

const AT = '2026-11-24T10:00:00.000Z';

const payload: CartUpdatedPayload = {
  cart_id: '00000000-0000-4000-8000-000000000016',
  guest_session_id: '00000000-0000-4000-8000-000000000017',
  table_id: null,
  version: 2,
  status: 'open',
  items: [],
  totals: {
    subtotal: '0.00',
    tax: '0.00',
    service_charge: '0.00',
    discount: '0.00',
    total: '0.00',
  },
  filters: { allergens: [] },
  allergy_flags: [],
  updated_at: AT,
};

function envelope(type: string, body: unknown): EventEnvelope {
  return {
    id: 7,
    type,
    branch_id: null,
    occurred_at: AT,
    payload: body,
  } as unknown as EventEnvelope;
}

describe('cartUpdateFromEnvelope', () => {
  it('returns the payload for cart.updated', () => {
    expect(cartUpdateFromEnvelope(envelope('cart.updated', payload))).toEqual(payload);
  });

  it('ignores other event types on the shared stream', () => {
    expect(cartUpdateFromEnvelope(envelope('item.sold_out', { menu_item_id: 'x' }))).toBeNull();
    expect(cartUpdateFromEnvelope(envelope('print.requested', { print_job_id: 'x' }))).toBeNull();
  });
});
