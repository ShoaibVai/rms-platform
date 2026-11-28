import { describe, expect, it } from 'vitest';
import type { CartUpdatedPayload } from '@rms/shared-types';
import { parseEventEnvelope } from './event-stream.js';

/**
 * ADR-003 / ADR-013: the gateway reads the outbox stream directly, so the
 * envelope parser is the only thing standing between a malformed entry and a
 * bad `cart.delta` push. Poison entries must return `null` (and be acked).
 */
const BRANCH = '00000000-0000-4000-8000-000000000001';
const CART = '00000000-0000-4000-8000-000000000016';
const SESSION = '00000000-0000-4000-8000-000000000017';
const LINE = '00000000-0000-4000-8000-000000000018';
const ITEM = '00000000-0000-4000-8000-000000000019';
const AT = '2026-11-24T10:00:00.000Z';

function cartPayload(): CartUpdatedPayload {
  return {
    cart_id: CART,
    guest_session_id: SESSION,
    table_id: null,
    version: 3,
    status: 'open',
    items: [
      {
        line_id: LINE,
        menu_item_id: ITEM,
        name: 'Beef Biryani',
        qty: 2,
        unit_price: '480.00',
        modifiers: [],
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
    filters: { allergens: [] },
    allergy_flags: [],
    updated_at: AT,
  };
}

function record(overrides: Partial<Record<string, string>> = {}): Record<string, string> {
  return {
    id: '42',
    type: 'cart.updated',
    branch_id: BRANCH,
    occurred_at: AT,
    payload: JSON.stringify(cartPayload()),
    ...overrides,
  };
}

describe('parseEventEnvelope', () => {
  it('parses and schema-validates a cart.updated entry', () => {
    const envelope = parseEventEnvelope(record());
    expect(envelope?.type).toBe('cart.updated');
    expect(envelope?.id).toBe(42);
    expect((envelope?.payload as CartUpdatedPayload).version).toBe(3);
  });

  it('rejects an unknown event type', () => {
    expect(parseEventEnvelope(record({ type: 'cart.nope' }))).toBeNull();
  });

  it('rejects a non-numeric outbox id', () => {
    expect(parseEventEnvelope(record({ id: 'not-a-number' }))).toBeNull();
  });

  it('rejects malformed payload JSON', () => {
    expect(parseEventEnvelope(record({ payload: '{"version":' }))).toBeNull();
  });

  it('rejects a payload that fails its zod schema', () => {
    expect(parseEventEnvelope(record({ payload: JSON.stringify({ version: 3 }) }))).toBeNull();
  });
});
