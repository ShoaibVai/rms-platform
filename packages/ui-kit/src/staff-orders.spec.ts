import { describe, expect, it } from 'vitest';
import type { ApiClient } from './api.js';
import { createStaffOrderClient } from './staff-orders.js';

interface Call {
  path: string;
  body: unknown;
  idempotencyKey?: string;
}

function stubApi(): { api: ApiClient; calls: Call[] } {
  const calls: Call[] = [];
  const api = {
    post: async (path: string, body?: unknown, options?: { idempotencyKey?: string }) => {
      calls.push({ path, body, idempotencyKey: options?.idempotencyKey });
      return path.endsWith('/fire')
        ? { order_id: 'order-1', status: 'fired' }
        : {
            order: { id: 'order-1', order_no: 'T02-0001', total: '10.00' },
            order_events_cursor: 1,
          };
    },
  } as unknown as ApiClient;
  return { api, calls };
}

/**
 * ADR-015 / Stage 5: staff ordering stays on `/s/orders` but reuses one
 * `Idempotency-Key` per draft, so a retry cannot create a duplicate order.
 */
describe('createStaffOrderClient', () => {
  it('posts the order and fire with the same idempotency key', async () => {
    const { api, calls } = stubApi();
    const client = createStaffOrderClient(api);

    const created = await client.create(
      {
        table_id: 'table-1',
        channel: 'waiter',
        items: [{ menu_item_id: 'item-1', qty: 2 }],
        allergy_flags: ['peanuts'],
      },
      'key-1',
    );
    await client.fire(created.order.id, 'key-1');

    expect(calls[0]?.path).toBe('/s/orders');
    expect(calls[0]?.idempotencyKey).toBe('key-1');
    expect(calls[0]?.body).toMatchObject({ table_id: 'table-1', allergy_flags: ['peanuts'] });
    expect(calls[1]?.path).toBe('/s/orders/order-1/fire');
    expect(calls[1]?.idempotencyKey).toBe('key-1');
  });

  it('lets the transport generate a key when none is supplied', async () => {
    const { api, calls } = stubApi();
    const client = createStaffOrderClient(api);
    await client.create({ table_id: 't', channel: 'waiter', items: [] });
    expect(calls[0]?.idempotencyKey).toBeUndefined();
  });
});
