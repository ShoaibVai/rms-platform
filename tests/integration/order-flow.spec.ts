import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * End-to-end Phase 2 gate: QR session → menu → order → outbox → stream → socket,
 * plus idempotency, KDS completion and webhook settlement.
 *
 * Runs against the built api (`node dist/hono/main.js`) and the compose Postgres/Redis.
 *   pnpm build && pnpm test:integration
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3100;
const BASE = `http://127.0.0.1:${PORT}`;
const RAZORPAY_SECRET = 'whsec_test_secret';

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

interface ApiResult<T> {
  status: number;
  body: T;
  headers: Headers;
}

async function api<T = Record<string, unknown>>(
  route: string,
  options: {
    token?: string;
    method?: string;
    body?: unknown;
    key?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...options.headers,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.key) headers['idempotency-key'] = options.key;

  const response = await fetch(BASE + route, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    throw new Error(`${options.method ?? 'GET'} ${route} -> ${response.status}: ${text}`);
  }
  return { status: response.status, body: body as T, headers: response.headers };
}

async function waitForHealth(timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('api did not become healthy');
}

function waitForEvent(
  socket: Socket,
  type: string,
  predicate: (message: Record<string, unknown>) => boolean,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('event', handler);
      reject(new Error(`timed out waiting for ${type}`));
    }, timeoutMs);

    const handler = (message: Record<string, unknown>): void => {
      if (message.type !== type) return;
      if (!predicate(message)) return;
      clearTimeout(timer);
      socket.off('event', handler);
      resolve(message);
    };
    socket.on('event', handler);
  });
}

describe.skipIf(!enabled)('order flow (Phase 2 exit gate)', () => {
  let child: ChildProcess;
  let owner: Client;
  let socket: Socket;
  let manager: Record<string, string>;
  let waiter: Record<string, string>;
  let chef: Record<string, string>;
  let guestToken: string;

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'true',
        HONO_SOCKET_EMITTER: 'true',
        RAZORPAY_WEBHOOK_SECRET: RAZORPAY_SECRET,
        SOCKET_CONSUMER_GROUP: 'api-sockets-test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));

    await waitForHealth();

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    manager = await login('manager@demo.rms');
    waiter = await login('waiter@demo.rms');
    chef = await login('chef@demo.rms');

    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    guestToken = session.body.session_token;

    socket = io(`${BASE}/staff`, {
      auth: { token: manager.access_token },
      transports: ['websocket'],
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (error) => reject(error));
    });
  }, 60_000);

  afterAll(async () => {
    socket?.close();
    await owner?.end().catch(() => undefined);
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3000))]);
    }
  });

  async function login(email: string): Promise<Record<string, string>> {
    const result = await api<Record<string, string>>('/s/auth/login', {
      method: 'POST',
      body: { email, password: 'demo1234!' },
    });
    return result.body;
  }

  async function primeOrder(): Promise<{
    itemId: string;
    modifierIds: string[];
    sessionToken: string;
  }> {
    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: guestToken,
    });
    const item =
      menu.body.items.find((entry) => entry.slug === 'chicken-biryani') ?? menu.body.items[0];
    if (!item) throw new Error('menu is empty');
    const detail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${item.id}`, { token: guestToken });

    return {
      itemId: item.id,
      modifierIds: detail.body.modifier_groups.map((group) => {
        const pick = group.modifiers.find((m) => m.is_default) ?? group.modifiers[0];
        if (!pick) throw new Error('modifier group is empty');
        return pick.id;
      }),
      sessionToken: guestToken,
    };
  }

  it('places a QR order, delivers it over the socket and replays idempotently', async () => {
    const { itemId, modifierIds, sessionToken } = await primeOrder();
    const key = randomUUID();
    const body = {
      items: [{ menu_item_id: itemId, qty: 2, modifier_ids: modifierIds, notes: 'no onion' }],
      allergy_flags: ['peanuts'],
    };

    const placedEvent = waitForEvent(socket, 'order.placed', () => true);
    const created = await api<{
      order: { id: string; order_no: string; total: string };
      order_events_cursor: number;
    }>('/g/orders', { method: 'POST', token: sessionToken, key, body });
    const event = await placedEvent;

    expect(created.body.order.total).toMatch(/^\d+\.\d{2}$/);
    expect((event.payload as Record<string, unknown>).order_id).toBe(created.body.order.id);
    expect(event.branch_id).toBe('00000000-0000-4000-8000-000000000011');

    const replay = await api<{ order: { id: string } }>('/g/orders', {
      method: 'POST',
      token: sessionToken,
      key,
      body,
    });
    expect(replay.body.order.id).toBe(created.body.order.id);
    expect(replay.headers.get('idempotent-replay')).toBe('true');

    // The relay must publish the row within the replay window.
    const deadline = Date.now() + 10_000;
    let publishedAt: Date | null = null;
    while (Date.now() < deadline) {
      const row = await owner.query<{ published_at: Date | null }>(
        'SELECT published_at FROM outbox_events WHERE id = $1',
        [created.body.order_events_cursor],
      );
      publishedAt = row.rows[0]?.published_at ?? null;
      if (publishedAt) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(publishedAt).toBeTruthy();

    // Fire and complete in the kitchen: the last bump flips the order to ready.
    const fired = await api<{ lines: Array<{ line_id: string }> }>(
      `/s/orders/${created.body.order.id}/fire`,
      { method: 'POST', token: waiter.access_token },
    );
    expect(fired.body.lines.length).toBeGreaterThan(0);

    const readyEvent = waitForEvent(socket, 'order.ready', (message) => {
      const payload = message.payload as Record<string, unknown>;
      return payload.order_id === created.body.order.id;
    });

    const tickets = await api<{
      tickets: Array<{ order_id: string; items: Array<{ line_id: string }> }>;
    }>('/s/kds/tickets', { token: chef.access_token });
    const ticket = tickets.body.tickets.find((entry) => entry.order_id === created.body.order.id);
    expect(ticket).toBeDefined();

    for (const line of ticket?.items ?? []) {
      await api(`/s/kds/lines/${line.line_id}/bump`, { method: 'POST', token: chef.access_token });
    }
    await readyEvent;

    const detail = await api<{ status: string; timeline: unknown[] }>(
      `/g/orders/${created.body.order.id}`,
      {
        token: sessionToken,
      },
    );
    expect(detail.body.status).toBe('ready');
    expect(detail.body.timeline.length).toBeGreaterThan(0);
  });

  it('checks out a voice cart through the internal surface', async () => {
    const serviceToken = process.env.INTERNAL_SERVICE_TOKEN;
    expect(serviceToken).toBeTruthy();

    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t10' },
    });
    const sessionId = JSON.parse(
      Buffer.from(session.body.session_token.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as { sid: string };

    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: session.body.session_token,
    });
    const item = menu.body.items[0];
    if (!item) throw new Error('menu is empty');
    const detail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${item.id}`, { token: session.body.session_token });
    const modifierIds = detail.body.modifier_groups.map((group) => {
      const pick = group.modifiers.find((m) => m.is_default) ?? group.modifiers[0];
      if (!pick) throw new Error('modifier group is empty');
      return pick.id;
    });

    const cart = await api<{ version: number; totals: { total: string }; items: unknown[] }>(
      '/i/cart/items',
      {
        method: 'POST',
        token: serviceToken,
        body: {
          guest_session_id: sessionId.sid,
          menu_item_id: item.id,
          qty: 1,
          modifier_ids: modifierIds,
        },
      },
    );
    expect(cart.body.items).toHaveLength(1);
    expect(cart.body.totals.total).toMatch(/^\d+\.\d{2}$/);
    expect(cart.body.version).toBeGreaterThan(0);

    // ADR-013 §5: voice checkout is version-guarded, not a raw item list.
    // Raw fetch because the local `api` helper throws on non-2xx.
    const staleResponse = await fetch(`${BASE}/i/cart/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${serviceToken}` },
      body: JSON.stringify({
        guest_session_id: sessionId.sid,
        cart_version: cart.body.version - 1,
      }),
    });
    const staleBody = (await staleResponse.json()) as { type: string };
    expect(staleResponse.status).toBe(409);
    expect(staleBody.type).toContain('stale-cart');

    const checkout = await api<{ order: { channel: string; order_no: string } }>(
      '/i/cart/checkout',
      {
        method: 'POST',
        token: serviceToken,
        body: { guest_session_id: sessionId.sid, cart_version: cart.body.version },
      },
    );
    expect(checkout.status).toBe(201);
    expect(checkout.body.order.channel).toBe('voice');
  });

  it('settles a payment from a signed, idempotent webhook', async () => {
    // Self-contained: create and fire an order, then settle it from a signed webhook.
    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t05' },
    });
    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: session.body.session_token,
    });
    const item = menu.body.items[0];
    if (!item) throw new Error('menu is empty');
    const detail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${item.id}`, { token: session.body.session_token });
    const modifierIds = detail.body.modifier_groups.map((group) => {
      const pick = group.modifiers.find((m) => m.is_default) ?? group.modifiers[0];
      if (!pick) throw new Error('modifier group is empty');
      return pick.id;
    });

    const created = await api<{ order: { id: string; total: string } }>('/g/orders', {
      method: 'POST',
      token: session.body.session_token,
      key: randomUUID(),
      body: {
        items: [{ menu_item_id: item.id, qty: 1, modifier_ids: modifierIds }],
        allergy_flags: [],
      },
    });
    await api(`/s/orders/${created.body.order.id}/fire`, {
      method: 'POST',
      token: waiter.access_token,
    });

    const order = {
      id: created.body.order.id,
      total: created.body.order.total,
      branch_id: '00000000-0000-4000-8000-000000000011',
      org_id: '00000000-0000-4000-8000-000000000001',
    };
    const providerRef = `pay_test_${randomUUID().slice(0, 8)}`;
    await owner.query(
      `INSERT INTO payments (id, order_id, branch_id, provider, provider_ref, method, amount, status)
       VALUES ($1, $2, $3, 'razorpay', $4, 'upi_qr', $5, 'pending')`,
      [randomUUID(), order.id, order.branch_id, providerRef, order.total],
    );

    const eventId = `evt_${randomUUID()}`;
    const payload = {
      event: 'payment.captured',
      payload: {
        event_id: eventId,
        payment: {
          entity: {
            id: providerRef,
            amount: Math.round(Number(order.total) * 100),
            notes: { order_id: order.id, branch_id: order.branch_id, org_id: order.org_id },
          },
        },
      },
    };
    const raw = JSON.stringify(payload);
    const signature = createHmac('sha256', RAZORPAY_SECRET).update(raw).digest('hex');

    const first = await api<{ received: boolean; duplicate: boolean }>(
      '/webhooks/payments/razorpay',
      {
        method: 'POST',
        headers: { 'x-razorpay-signature': signature },
        body: payload,
      },
    );
    expect(first.body).toEqual({ received: true, duplicate: false });

    const second = await api<{ received: boolean; duplicate: boolean }>(
      '/webhooks/payments/razorpay',
      {
        method: 'POST',
        headers: { 'x-razorpay-signature': signature },
        body: payload,
      },
    );
    expect(second.body).toEqual({ received: true, duplicate: true });

    const payment = await owner.query<{ status: string }>(
      'SELECT status FROM payments WHERE provider_ref = $1',
      [providerRef],
    );
    expect(payment.rows[0]?.status).toBe('captured');

    const closed = await owner.query<{ status: string }>(
      'SELECT status FROM orders WHERE id = $1',
      [order.id],
    );
    expect(closed.rows[0]?.status).toBe('closed');

    const webhook = await owner.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM webhook_events WHERE provider = $1 AND event_id = $2',
      ['razorpay', eventId],
    );
    expect(webhook.rows[0]?.count).toBe('1');
  });

  it('rejects a webhook with a bad signature', async () => {
    const result = await fetch(`${BASE}/webhooks/payments/razorpay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'deadbeef' },
      body: JSON.stringify({ event: 'payment.captured', payload: {} }),
    });
    expect(result.status).toBe(400);
  });

  it('replays missed events for a reconnecting client (ADR-006)', async () => {
    const replaySocket = io(`${BASE}/staff`, {
      auth: { token: manager.access_token, last_event_id: 0 },
      transports: ['websocket'],
    });

    try {
      const message = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no replay within 5s')), 5000);
        replaySocket.on('event', (candidate: Record<string, unknown>) => {
          if (candidate.type === 'state.resync') return;
          if (typeof candidate.id !== 'number') return;
          clearTimeout(timer);
          resolve(candidate);
        });
      });

      expect(message.id).toBeGreaterThan(0);
      expect(typeof message.type).toBe('string');
      expect(message.branch_id).toBeTruthy();
    } finally {
      replaySocket.close();
    }
  });
});
