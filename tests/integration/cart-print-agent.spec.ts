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
 * P1-7 contract additions on the Hono surface:
 * - durable cart (ADR-013): tap mutations, version-guarded checkout, stale 409,
 *   `sold_out_line_ids` and one `cart.updated` outbox row per mutation;
 * - print ledger (ADR-014): reprint returns `print_job_id` and the admin read;
 * - guest agent (UI-11/16): quick replies and the 409 without a live session.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3126;
const BASE = `http://127.0.0.1:${PORT}`;
const BRANCH = '00000000-0000-4000-8000-000000000011';
const QR = 'qr-branch-1-t04';

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

async function api<T>(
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
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

async function waitForHealth(timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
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

interface Cart {
  guest_session_id: string;
  cart_id: string | null;
  table_id: string | null;
  version: number;
  status: string;
  items: Array<{ line_id: string; menu_item_id: string; qty: number; notes: string | null }>;
  totals: { total: string };
  filters: { allergens: string[] };
}

describe.skipIf(!enabled)('durable cart, print ledger and guest agent', () => {
  let child: ChildProcess;
  let owner: Client;
  let guestToken: string;
  let managerToken: string;
  let waiterToken: string;
  let chefToken: string;
  let itemId: string;
  let modifierIds: string[];
  let cart: Cart;
  let orderId: string;

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'false',
        HONO_SOCKET_EMITTER: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[api] ${chunk}`));
    await waitForHealth();

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: QR },
    });
    guestToken = session.body.session_token;

    const login = async (email: string): Promise<string> => {
      const result = await api<{ access_token: string }>('/s/auth/login', {
        method: 'POST',
        body: { email, password: 'demo1234!' },
      });
      return result.body.access_token;
    };
    managerToken = await login('manager@demo.rms');
    waiterToken = await login('waiter@demo.rms');
    chefToken = await login('chef@demo.rms');

    const menu = await api<{ items: Array<{ id: string }> }>('/g/menu', { token: guestToken });
    const item = menu.body.items[0];
    if (!item) throw new Error('seeded menu is empty');
    itemId = item.id;
    const detail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${itemId}`, { token: guestToken });
    modifierIds = detail.body.modifier_groups.map((group) => {
      const pick = group.modifiers.find((modifier) => modifier.is_default) ?? group.modifiers[0];
      if (!pick) throw new Error('modifier group is empty');
      return pick.id;
    });
  }, 90_000);

  afterAll(async () => {
    await owner?.end().catch(() => undefined);
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3_000))]);
    }
  });

  it('serves an empty durable cart before the first tap', async () => {
    const empty = await api<Cart>('/g/cart', { token: guestToken });
    expect(empty.status).toBe(200);
    expect(empty.body.items).toEqual([]);
    expect(empty.body.cart_id).toBeNull();
    expect(empty.body.version).toBe(0);
    expect(empty.body.status).toBe('open');
    expect(empty.body.filters).toEqual({ allergens: [] });
  });

  it('refuses the cart to anonymous and staff credentials', async () => {
    const anonymous = await api('/g/cart');
    expect(anonymous.status).toBe(401);

    const staff = await api('/g/cart', { token: managerToken });
    expect(staff.status).toBe(401);
  });

  it('adds, patches and removes a cart line, bumping the version each time', async () => {
    const added = await api<Cart>('/g/cart/items', {
      method: 'POST',
      token: guestToken,
      key: randomUUID(),
      body: { menu_item_id: itemId, qty: 1, modifier_ids: modifierIds, notes: 'no onion' },
    });
    expect(added.status).toBe(201);
    expect(added.body.items).toHaveLength(1);
    expect(added.body.version).toBe(1);
    expect(added.body.cart_id).toBeTruthy();
    const lineId = added.body.items[0]?.line_id;
    if (!lineId) throw new Error('cart line missing');

    const patched = await api<Cart>(`/g/cart/items/${lineId}`, {
      method: 'PATCH',
      token: guestToken,
      body: { qty: 2, cart_version: added.body.version },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.items[0]?.qty).toBe(2);
    expect(patched.body.version).toBe(added.body.version + 1);

    const stalePatch = await api<{ type: string }>(`/g/cart/items/${lineId}`, {
      method: 'PATCH',
      token: guestToken,
      body: { qty: 3, cart_version: added.body.version },
    });
    expect(stalePatch.status).toBe(409);
    expect(stalePatch.body.type).toContain('stale-cart');

    const removed = await api<Cart>(`/g/cart/items/${lineId}`, {
      method: 'DELETE',
      token: guestToken,
    });
    expect(removed.status).toBe(200);
    expect(removed.body.items).toEqual([]);
    expect(removed.body.version).toBe(patched.body.version + 1);

    cart = removed.body;
  });

  it('persists the UI-13 allergy chips on the draft', async () => {
    const filtered = await api<Cart>('/g/cart/filters', {
      method: 'POST',
      token: guestToken,
      body: { allergens: ['peanuts', 'shellfish'] },
    });
    expect(filtered.status).toBe(200);
    expect(filtered.body.filters.allergens).toEqual(['peanuts', 'shellfish']);
    expect(filtered.body.version).toBe(cart.version + 1);
    cart = filtered.body;
  });

  it('writes one cart.updated outbox row per mutation', async () => {
    const rows = await owner.query<{ event_type: string; payload: { version: number } }>(
      `SELECT event_type, payload
         FROM outbox_events
        WHERE aggregate_type = 'cart' AND aggregate_id = $1
        ORDER BY id`,
      [cart.cart_id],
    );
    expect(rows.rowCount).toBe(4); // add, patch, delete, filters
    expect(rows.rows.every((row) => row.event_type === 'cart.updated')).toBe(true);
    expect(rows.rows.map((row) => row.payload.version)).toEqual([1, 2, 3, 4]);
  });

  it('rejects a checkout with a stale cart_version and keeps the cart', async () => {
    const stale = await api<{ type: string; current_version: number }>('/g/cart/checkout', {
      method: 'POST',
      token: guestToken,
      body: { cart_version: cart.version - 1 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.type).toContain('stale-cart');
    expect(stale.body.current_version).toBe(cart.version);

    const unchanged = await api<Cart>('/g/cart', { token: guestToken });
    expect(unchanged.body.version).toBe(cart.version);
    expect(unchanged.body.status).toBe('open');
  });

  it('converts the cart into an order with the current version', async () => {
    const added = await api<Cart>('/g/cart/items', {
      method: 'POST',
      token: guestToken,
      key: randomUUID(),
      body: { menu_item_id: itemId, qty: 1, modifier_ids: modifierIds },
    });
    expect(added.status).toBe(201);

    const checkedOut = await api<{
      order: { id: string; order_no: string; total: string };
      order_events_cursor: number;
    }>('/g/cart/checkout', {
      method: 'POST',
      token: guestToken,
      key: randomUUID(),
      body: { cart_version: added.body.version },
    });
    expect(checkedOut.status).toBe(201);
    expect(checkedOut.body.order.order_no).toMatch(/.+-\d{4}$/);
    expect(checkedOut.body.order_events_cursor).toBeGreaterThan(0);
    orderId = checkedOut.body.order.id;

    const after = await api<Cart>('/g/cart', { token: guestToken });
    expect(after.body.status).toBe('converted');
  });

  it('returns sold_out_line_ids when a cart line was 86d before checkout', async () => {
    const other = await api<{ items: Array<{ id: string }> }>('/g/menu', { token: guestToken });
    const second = other.body.items.find((candidate) => candidate.id !== itemId);
    if (!second) throw new Error('seeded menu has one item');
    const secondDetail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${second.id}`, { token: guestToken });
    const secondModifiers = secondDetail.body.modifier_groups
      .map(
        (group) =>
          (group.modifiers.find((modifier) => modifier.is_default) ?? group.modifiers[0])?.id,
      )
      .filter((id): id is string => typeof id === 'string');

    const added = await api<Cart>('/g/cart/items', {
      method: 'POST',
      token: guestToken,
      key: randomUUID(),
      body: { menu_item_id: second.id, qty: 1, modifier_ids: secondModifiers },
    });
    expect(added.status).toBe(201);
    const lineId = added.body.items[0]?.line_id;
    if (!lineId) throw new Error('cart line missing');

    // 86 the item behind the guest's back through the admin surface (MGT-16).
    const soldOutItem = await api<{ is_available: boolean }>(
      `/a/branches/${BRANCH}/overrides/${second.id}`,
      {
        method: 'PUT',
        token: managerToken,
        body: { is_available: false, is_hidden: false },
      },
    );
    expect(soldOutItem.status).toBe(200);

    try {
      const soldOut = await api<{ type: string; sold_out_line_ids: string[] }>('/g/cart/checkout', {
        method: 'POST',
        token: guestToken,
        key: randomUUID(),
        body: { cart_version: added.body.version },
      });
      expect(soldOut.status).toBe(409);
      expect(soldOut.body.type).toContain('sold-out');
      expect(soldOut.body.sold_out_line_ids).toContain(lineId);
    } finally {
      await api(`/a/branches/${BRANCH}/overrides/${second.id}`, {
        method: 'PUT',
        token: managerToken,
        body: { is_available: true, is_hidden: false },
      });
    }
  });

  it('serves quick replies and refuses agent turns without a live session', async () => {
    const replies = await api<{ replies: Array<{ id: string; label: string; price: string }> }>(
      '/g/agent/quick-replies',
      { token: guestToken },
    );
    expect(replies.status).toBe(200);
    expect(replies.body.replies.length).toBeGreaterThan(0);
    expect(replies.body.replies[0]?.label).toBeTruthy();

    const turn = await api<{ type: string }>('/g/agent/turns', {
      method: 'POST',
      token: guestToken,
      body: { role: 'guest', text: 'one biryani please' },
    });
    expect(turn.status).toBe(409);
    expect(turn.body.type).toContain('voice-session-required');
  });

  it('appends agent turns once the voice session exists', async () => {
    const serviceToken = process.env.INTERNAL_SERVICE_TOKEN;
    if (!serviceToken) throw new Error('INTERNAL_SERVICE_TOKEN is required');

    const bootstrapped = await api<{ session_id: string }>('/i/voice/sessions', {
      method: 'POST',
      token: serviceToken,
      body: { guest_token: guestToken },
    });
    expect(bootstrapped.status).toBe(201);

    const turn = await api<{ session_id: string; turn_idx: number }>('/g/agent/turns', {
      method: 'POST',
      token: guestToken,
      body: { role: 'guest', text: 'what do you recommend?' },
    });
    expect(turn.status).toBe(201);
    expect(turn.body.session_id).toBe(bootstrapped.body.session_id);
    expect(turn.body.turn_idx).toBe(0);

    const stored = await owner.query<{ role: string; text: string }>(
      'SELECT role, text FROM voice_turns WHERE session_id = $1 ORDER BY turn_idx',
      [bootstrapped.body.session_id],
    );
    expect(stored.rows[0]).toMatchObject({ role: 'guest', text: 'what do you recommend?' });
  });

  it('writes a queued print job on reprint and lists it for the branch', async () => {
    const reprint = await api<{ order_id: string; status: string; print_job_id: string }>(
      `/s/kds/tickets/${orderId}/reprint`,
      { method: 'POST', token: chefToken },
    );
    expect(reprint.status).toBe(202);
    expect(reprint.body.status).toBe('queued');
    expect(reprint.body.print_job_id).toBeTruthy();

    const job = await owner.query<{ status: string; kind: string; attempts: number }>(
      'SELECT status, kind, attempts FROM print_jobs WHERE id = $1',
      [reprint.body.print_job_id],
    );
    expect(job.rows[0]).toMatchObject({ status: 'queued', kind: 'kot_reprint', attempts: 0 });

    const event = await owner.query<{ event_type: string }>(
      `SELECT event_type FROM outbox_events
        WHERE aggregate_type = 'print_job' AND aggregate_id = $1`,
      [reprint.body.print_job_id],
    );
    expect(event.rows[0]?.event_type).toBe('print.requested');

    const listed = await api<{
      jobs: Array<{ id: string; status: string; attempts: number; last_error: string | null }>;
    }>(`/a/branches/${BRANCH}/print-jobs?limit=10`, { token: managerToken });
    expect(listed.status).toBe(200);
    expect(listed.body.jobs.some((row) => row.id === reprint.body.print_job_id)).toBe(true);
  });

  it('keeps the print ledger off the waiter role (kds.bump only)', async () => {
    const denied = await api(`/a/branches/${BRANCH}/print-jobs`, { token: waiterToken });
    expect(denied.status).toBe(403);

    const anonymous = await api(`/a/branches/${BRANCH}/print-jobs`);
    expect(anonymous.status).toBe(401);
  });
});
