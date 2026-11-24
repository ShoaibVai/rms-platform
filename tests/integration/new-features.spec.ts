import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * A.2/B gate: merchant QR settlement (no gateway), review capture, inventory,
 * reservations and reports on the built api.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3106;
const BASE = `http://127.0.0.1:${PORT}`;
const BRANCH = '00000000-0000-4000-8000-000000000011';
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

async function call<T = Record<string, unknown>>(
  route: string,
  options: {
    token?: string;
    method?: string;
    body?: unknown;
    key?: string;
  } = {},
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.key) headers['idempotency-key'] = options.key;
  const response = await fetch(BASE + route, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const body = text ? (JSON.parse(text) as T) : (null as T);
  if (!response.ok) {
    throw Object.assign(new Error(`${options.method ?? 'GET'} ${route} -> ${response.status}`), {
      status: response.status,
      body,
    });
  }
  return { status: response.status, body };
}

async function health(): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch {
      // starting
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('api did not become healthy');
}

describe.skipIf(!enabled)('merchant QR, reviews, inventory, reservations and reports', () => {
  let child: ChildProcess;
  let owner: Client;
  let manager: { access_token: string };
  let waiter: { access_token: string };
  let guestToken: string;
  let orderId: string;
  let orderTotal: string;
  let methodId: string;

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      if (!text.includes('Nest')) process.stderr.write(text);
    });
    await health();

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    manager = (
      await call<{ access_token: string }>('/s/auth/login', {
        method: 'POST',
        body: { email: 'manager@demo.rms', password: 'demo1234!' },
      })
    ).body;
    waiter = (
      await call<{ access_token: string }>('/s/auth/login', {
        method: 'POST',
        body: { email: 'waiter@demo.rms', password: 'demo1234!' },
      })
    ).body;

    const session = await call<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t03' },
    });
    guestToken = session.body.session_token;
  }, 60_000);

  afterAll(async () => {
    await owner?.end().catch(() => undefined);
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3000))]);
    }
  });

  it('uploads a merchant QR and returns it with the outstanding amount', async () => {
    const saved = await call<{ methods: Array<{ id: string; label: string }> }>(
      `/a/branches/${BRANCH}/payment-methods`,
      {
        method: 'PUT',
        token: manager.access_token,
        body: {
          methods: [
            {
              label: 'bKash',
              account_name: 'RMS Restaurant',
              account_number: '01700000000',
              note: 'Scan and pay the exact amount',
              qr_image: PNG,
              is_active: true,
              sort: 0,
            },
          ],
        },
      },
    );
    expect(saved.body.methods).toHaveLength(1);
    methodId = saved.body.methods[0]?.id ?? '';
    expect(methodId).toBeTruthy();
  });

  it('places an order and shows the QR payment option', async () => {
    const menu = await call<{ items: Array<{ id: string }> }>('/g/menu', { token: guestToken });
    const item = menu.body.items[0];
    if (!item) throw new Error('menu is empty');
    const detail = await call<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${item.id}`, { token: guestToken });
    const modifierIds = detail.body.modifier_groups.map((group) => {
      const pick = group.modifiers.find((modifier) => modifier.is_default) ?? group.modifiers[0];
      if (!pick) throw new Error('modifier group is empty');
      return pick.id;
    });
    const created = await call<{
      order: { id: string; total: string };
    }>('/g/orders', {
      method: 'POST',
      token: guestToken,
      key: randomUUID(),
      body: { items: [{ menu_item_id: item.id, qty: 1, modifier_ids: modifierIds }] },
    });
    orderId = created.body.order.id;
    orderTotal = created.body.order.total;
    await call(`/s/orders/${orderId}/fire`, { method: 'POST', token: waiter.access_token });

    const options = await call<{
      amount: string;
      reference: string;
      methods: Array<{ id: string; label: string }>;
    }>(`/g/orders/${orderId}/pay/options`, { token: guestToken });
    expect(options.body.amount).toBe(orderTotal);
    expect(options.body.methods.map((method) => method.label)).toContain('bKash');
  });

  it('lets the guest claim, the waiter confirm and the order close', async () => {
    const claim = await call<{ payment_id: string; status: string; amount: string }>(
      `/g/orders/${orderId}/pay/qr-claim`,
      {
        method: 'POST',
        token: guestToken,
        body: { method_id: methodId, amount: orderTotal, customer_reference: 'TXN-123' },
      },
    );
    expect(claim.body.status).toBe('pending');

    const pending = await call<{
      payments: Array<{ payment_id: string; customer_reference: string }>;
    }>('/s/payments/pending', { token: waiter.access_token });
    expect(
      pending.body.payments.some((payment) => payment.payment_id === claim.body.payment_id),
    ).toBe(true);

    const decided = await call<{ status: string; order_closed: boolean }>(
      `/s/payments/${claim.body.payment_id}/decide`,
      { method: 'POST', token: waiter.access_token, body: { decision: 'confirm' } },
    );
    expect(decided.body.status).toBe('captured');
    expect(decided.body.order_closed).toBe(true);

    const receipt = await call<{ payments: Array<{ status: string; method: string }> }>(
      `/g/orders/${orderId}/receipt`,
      { token: guestToken },
    );
    expect(receipt.body.payments[0]?.status).toBe('captured');
  });

  it('accepts one review per closed order and lists it in the inbox', async () => {
    const created = await call<{ rating: number; status: string }>(`/g/orders/${orderId}/review`, {
      method: 'POST',
      token: guestToken,
      body: { rating: 5, comment: 'Great biryani' },
    });
    expect(created.body.rating).toBe(5);

    const second = await fetch(`${BASE}/g/orders/${orderId}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${guestToken}` },
      body: JSON.stringify({ rating: 4 }),
    });
    expect(second.status).toBe(409);

    const inbox = await call<{ reviews: Array<{ rating: number; comment: string | null }> }>(
      `/a/branches/${BRANCH}/reviews`,
      { token: manager.access_token },
    );
    expect(inbox.body.reviews.some((review) => review.comment === 'Great biryani')).toBe(true);
  });

  it('adjusts inventory and records the movement', async () => {
    const inventory = await call<{
      levels: Array<{ ingredient_id: string; qty_on_hand: string }>;
    }>(`/a/branches/${BRANCH}/inventory`, { token: manager.access_token });
    const ingredient = inventory.body.levels[0];
    if (!ingredient) throw new Error('inventory is empty');
    const before = Number(ingredient.qty_on_hand);

    const adjusted = await call<{ qty_on_hand: string }>(`/a/branches/${BRANCH}/inventory/adjust`, {
      method: 'POST',
      token: manager.access_token,
      body: { ingredient_id: ingredient.ingredient_id, delta: '2.000', reason: 'delivery' },
    });
    expect(Number(adjusted.body.qty_on_hand)).toBeCloseTo(before + 2, 3);

    const movements = await call<{ movements: Array<{ movement_type: string }> }>(
      `/a/branches/${BRANCH}/inventory/movements?limit=5`,
      { token: manager.access_token },
    );
    expect(movements.body.movements.some((row) => row.movement_type === 'adjustment')).toBe(true);
  });

  it('prevents double-booking the same table and slot', async () => {
    const floor = await call<{ zones: Array<{ tables: Array<{ id: string }> }> }>(
      `/s/floor?branch_id=${BRANCH}`,
      { token: manager.access_token },
    );
    const tableId = floor.body.zones[0]?.tables[0]?.id;
    if (!tableId) throw new Error('floor is empty');
    const slot = new Date(Date.now() + 3 * 86_400_000).toISOString();

    await call(`/a/branches/${BRANCH}/reservations`, {
      method: 'POST',
      token: manager.access_token,
      body: { party_size: 2, slot, table_id: tableId, source: 'phone' },
    });

    const duplicate = await fetch(`${BASE}/a/branches/${BRANCH}/reservations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${manager.access_token}`,
      },
      body: JSON.stringify({ party_size: 4, slot, table_id: tableId, source: 'phone' }),
    });
    expect(duplicate.status).toBe(409);
  });

  it('serves sales rows, voice funnel and insights', async () => {
    const date = new Date().toISOString().slice(0, 10);
    const sales = await call<{ rows: unknown[]; totals: { revenue: string } }>(
      `/a/branches/${BRANCH}/reports/sales?by=item&date=${date}`,
      { token: manager.access_token },
    );
    expect(Array.isArray(sales.body.rows)).toBe(true);

    const funnel = await call<{ sessions: number }>(
      `/a/branches/${BRANCH}/reports/voice-funnel?date=${date}`,
      { token: manager.access_token },
    );
    expect(typeof funnel.body.sessions).toBe('number');

    const insights = await call<{ insights: Array<{ id: string }> }>(
      `/a/branches/${BRANCH}/reports/insights?date=${date}`,
      { token: manager.access_token },
    );
    expect(insights.body.insights.length).toBeGreaterThan(0);
  });
});
