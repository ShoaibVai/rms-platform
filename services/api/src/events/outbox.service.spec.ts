import { describe, expect, it } from 'vitest';
import type { Transaction } from '@rms/db/drizzle';
import { OutboxService, eventCursor } from './outbox.service.js';

const BRANCH = '00000000-0000-4000-8000-000000000011';
const ORDER = '00000000-0000-4000-8000-000000000901';

/**
 * Minimal Drizzle transaction double: `appendDrizzle` only uses
 * `insert(table).values(row).returning({ id })`.
 */
function fakeTx(captured: Array<Record<string, unknown>>): Transaction {
  return {
    insert: () => ({
      values: (row: Record<string, unknown>) => ({
        returning: async () => {
          captured.push(row);
          return [{ id: 42 }];
        },
      }),
    }),
  } as unknown as Transaction;
}

const VALID_PAYLOAD = {
  order_id: ORDER,
  order_no: 'T01-0001',
  table_id: null,
  channel: 'qr',
  items: [
    {
      line_id: '00000000-0000-4000-8000-000000000902',
      name: 'Beef Biryani',
      qty: 1,
      station: 'grill',
      notes: null,
      allergy_callout: null,
      status: 'pending',
    },
  ],
  allergy_flags: [],
  totals: { subtotal: '480.00', tax: '24.00', total: '504.00' },
};

describe('OutboxService payload validation (ADR-003)', () => {
  it('writes a zod-validated event and returns its id', async () => {
    const captured: Array<Record<string, unknown>> = [];
    const service = new OutboxService();

    const id = await service.appendDrizzle(fakeTx(captured), {
      aggregateType: 'order',
      aggregateId: ORDER,
      eventType: 'order.placed',
      branchId: BRANCH,
      payload: VALID_PAYLOAD,
    });

    expect(id).toBe(42n);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ eventType: 'order.placed', branchId: BRANCH });
  });

  it('refuses a poisoned payload before it can reach consumers', async () => {
    const captured: Array<Record<string, unknown>> = [];
    const service = new OutboxService();

    await expect(
      service.appendDrizzle(fakeTx(captured), {
        aggregateType: 'order',
        aggregateId: ORDER,
        eventType: 'order.placed',
        branchId: BRANCH,
        payload: { ...VALID_PAYLOAD, totals: { subtotal: 480 } },
      }),
    ).rejects.toMatchObject({ problem: { status: 400 } });

    expect(captured).toHaveLength(0);
  });

  it('exposes bigint cursors as numbers', () => {
    expect(eventCursor(481_500n)).toBe(481_500);
    expect(Number.isSafeInteger(eventCursor(4_815_000_000n))).toBe(true);
  });
});
