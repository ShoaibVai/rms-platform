import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Phase 3 exit gate (worker half): api with the interim relay disabled + the
 * worker process. Proves relay → stream → side effects, low-stock, loyalty,
 * notify, DLQ and replay idempotency.
 *
 *   pnpm build && pnpm test:integration
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const WORKER_DIR = path.join(ROOT, 'services/worker');
const API_PORT = 3200;
const WORKER_PORT = 3201;
const BASE = `http://127.0.0.1:${API_PORT}`;
const BRANCH = '00000000-0000-4000-8000-000000000011';
const INGREDIENT_RICE = '00000000-0000-4000-8000-000000000901';
const GUEST_ID = '00000000-0000-4000-8000-000000001101';

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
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
  } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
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
  if (!response.ok) throw new Error(`${route} -> ${response.status}: ${text}`);
  return { status: response.status, body: body as T, headers: response.headers };
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // starting
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${url} did not become healthy`);
}

async function waitFor<T>(
  label: string,
  probe: () => Promise<T | null | undefined>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null && value !== undefined && value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe.skipIf(!enabled)('worker flow (Phase 3 exit gate)', () => {
  let apiProcess: ChildProcess | null = null;
  let workerProcess: ChildProcess | null = null;
  let owner: Client;
  let redis: Redis;
  let printer: Server;
  let printerBytes = Buffer.alloc(0);
  let waiterToken = '';
  let chefToken = '';
  let guestToken = '';
  let itemId = '';
  let modifierIds: string[] = [];
  let replayFromId = '';
  const notifyKey = `rms:notify:test:${randomUUID()}`;

  beforeAll(async () => {
    printer = createServer((socket) => {
      socket.on('data', (chunk: Buffer) => {
        printerBytes = Buffer.concat([printerBytes, chunk]);
      });
    });
    await new Promise<void>((resolve) => printer.listen(0, '127.0.0.1', resolve));
    const printerPort = (printer.address() as { port: number }).port;

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null });

    await owner.query(
      `UPDATE branch_inventory SET qty_on_hand = '10.100'
       WHERE branch_id = $1 AND ingredient_id = $2`,
      [BRANCH, INGREDIENT_RICE],
    );

    apiProcess = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(API_PORT),
        OUTBOX_RELAY_IN_API: 'false',
        SOCKET_CONSUMER_GROUP: `api-sockets-worker-test-${randomUUID().slice(0, 6)}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    apiProcess.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[api] ${chunk}`));
    await waitForHttp(`${BASE}/health`);

    const waiter = await api<Record<string, string>>('/s/auth/login', {
      method: 'POST',
      body: { email: 'waiter@demo.rms', password: 'demo1234!' },
    });
    waiterToken = waiter.body.access_token ?? '';

    const chef = await api<Record<string, string>>('/s/auth/login', {
      method: 'POST',
      body: { email: 'chef@demo.rms', password: 'demo1234!' },
    });
    chefToken = chef.body.access_token ?? '';

    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    guestToken = session.body.session_token;

    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: guestToken,
    });
    const item = menu.body.items.find((entry) => entry.slug === 'chicken-biryani');
    if (!item) throw new Error('chicken-biryani is missing from the seeded menu');
    itemId = item.id;
    const detail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${itemId}`, { token: guestToken });
    modifierIds = detail.body.modifier_groups.map((group) => {
      const pick = group.modifiers.find((modifier) => modifier.is_default) ?? group.modifiers[0];
      if (!pick) throw new Error('empty modifier group');
      return pick.id;
    });

    workerProcess = spawn(process.execPath, ['dist/main.js'], {
      cwd: WORKER_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        WORKER_METRICS_PORT: String(WORKER_PORT),
        WORKER_STREAM_START_ID: '$',
        OUTBOX_POLL_MS: '100',
        PRINTER_ENDPOINTS: `tcp://127.0.0.1:${printerPort}`,
        PRINT_TIMEOUT_MS: '2000',
        NOTIFY_SINK: 'redis',
        NOTIFY_LIST_KEY: notifyKey,
        RETENTION_ENABLED: 'false',
        DLQ_MAX_ATTEMPTS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    workerProcess.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[worker] ${chunk}`));
    await waitForHttp(`http://127.0.0.1:${WORKER_PORT}/health`);
  }, 90_000);

  afterAll(async () => {
    for (const child of [workerProcess, apiProcess]) {
      if (child && !child.killed) {
        child.kill();
        await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3_000))]);
      }
    }
    await new Promise<void>((resolve) => printer?.close(() => resolve()));
    await redis?.quit().catch(() => undefined);
    await owner?.end().catch(() => undefined);
  });

  it('relays the order, prints the KOT, deducts inventory and raises low stock', async () => {
    const created = await api<{
      order: { id: string; order_no: string; total: string };
    }>('/g/orders', {
      method: 'POST',
      token: guestToken,
      key: randomUUID(),
      body: {
        items: [{ menu_item_id: itemId, qty: 1, modifier_ids: modifierIds }],
        allergy_flags: ['peanuts'],
      },
    });
    const order = created.body.order;
    const totals = await owner.query<{ subtotal: string; tax: string; total: string }>(
      `SELECT subtotal::text AS subtotal, tax_amount::text AS tax, total::text AS total
       FROM orders WHERE id = $1`,
      [order.id],
    );
    const orderTotals = totals.rows[0];
    if (!orderTotals) throw new Error('order totals missing');
    await api(`/s/orders/${order.id}/fire`, {
      method: 'POST',
      token: waiterToken,
    });
    const fireEvent = await owner.query<{ id: string }>(
      `SELECT id::text FROM outbox_events
       WHERE event_type = 'order.fired' AND aggregate_id = $1
       ORDER BY id DESC LIMIT 1`,
      [order.id],
    );
    replayFromId = fireEvent.rows[0]?.id ?? '';

    await waitFor('KOT printer bytes', async () =>
      printerBytes.toString('utf8').includes(order.order_no) ? true : null,
    );

    const printJob = await waitFor('print job ledger', async () => {
      const result = await owner.query<{ status: string }>(
        `SELECT status FROM print_jobs
         WHERE branch_id = $1 AND order_id = $2
         ORDER BY created_at DESC LIMIT 1`,
        [BRANCH, order.id],
      );
      return result.rows[0] ?? null;
    });
    expect(printJob.status).toBe('printed');

    // Reprint flows through print.requested: the API writes a queued ledger row,
    // the worker owns the transition and actually prints (ADR-014).
    const reprint = await api<{ print_job_id: string; status: string }>(
      `/s/kds/tickets/${order.id}/reprint`,
      { method: 'POST', token: chefToken },
    );
    expect(reprint.status).toBe(202);
    expect(reprint.body.status).toBe('queued');

    const reprintJob = await waitFor('reprint job printed', async () => {
      const result = await owner.query<{ status: string }>(
        `SELECT status FROM print_jobs WHERE id = $1`,
        [reprint.body.print_job_id],
      );
      return result.rows[0]?.status === 'printed' ? result.rows[0] : null;
    });
    expect(reprintJob.status).toBe('printed');
    await waitFor('reprint ticket bytes', async () =>
      printerBytes.toString('utf8').includes('REPRINT') ? true : null,
    );

    const movement = await waitFor('inventory movement', async () => {
      const result = await owner.query<{ delta: string }>(
        `SELECT delta::text AS delta FROM inventory_movements
         WHERE branch_id = $1 AND ingredient_id = $2
           AND movement_type = 'sale' AND reference->>'order_id' = $3
         LIMIT 1`,
        [BRANCH, INGREDIENT_RICE, order.id],
      );
      return result.rows[0] ?? null;
    });
    expect(Number(movement.delta)).toBeLessThan(0);

    const stock = await owner.query<{ qty: string }>(
      `SELECT qty_on_hand::text AS qty FROM branch_inventory
       WHERE branch_id = $1 AND ingredient_id = $2`,
      [BRANCH, INGREDIENT_RICE],
    );
    expect(Number(stock.rows[0]?.qty)).toBeLessThan(10.1);

    await waitFor('inventory.low_stock outbox event', async () => {
      const result = await owner.query<{ id: string }>(
        `SELECT id::text FROM outbox_events
         WHERE event_type = 'inventory.low_stock' AND aggregate_id = $1
           AND payload->>'order_id' IS NULL
           AND occurred_at > now() - interval '10 minutes'
         ORDER BY id DESC LIMIT 1`,
        [INGREDIENT_RICE],
      );
      return result.rows[0] ?? null;
    });

    const published = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM outbox_events
       WHERE event_type IN ('order.placed','order.fired','inventory.deducted','inventory.low_stock')
         AND published_at IS NOT NULL AND occurred_at > now() - interval '10 minutes'`,
    );
    expect(Number(published.rows[0]?.count)).toBeGreaterThan(0);

    await owner.query('UPDATE orders SET guest_id = $2 WHERE id = $1', [order.id, GUEST_ID]);
    await owner.query(
      `INSERT INTO outbox_events (branch_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, 'order', $2, 'order.closed', $3::jsonb)`,
      [
        BRANCH,
        order.id,
        JSON.stringify({
          order_id: order.id,
          totals: orderTotals,
          payment_ids: [],
        }),
      ],
    );

    const loyalty = await waitFor('loyalty accrual', async () => {
      const result = await owner.query<{ delta: number }>(
        `SELECT delta FROM loyalty_transactions
         WHERE order_id = $1 AND reason = 'order_accrual' LIMIT 1`,
        [order.id],
      );
      return result.rows[0] ?? null;
    });
    expect(loyalty.delta).toBeGreaterThan(0);

    const notification = await waitFor('notification outbox', async () => {
      const values = await redis.lrange(notifyKey, 0, -1);
      return values.find((value) => value.includes(order.id)) ?? null;
    });
    expect(notification).toContain('receipt');

    // Poisoned outbox row: relay must dead-letter it and mark it published so it
    // cannot stall the poll loop.
    const poison = await owner.query<{ id: string }>(
      `INSERT INTO outbox_events (branch_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, 'menu_item', $2, 'item.sold_out', '{}'::jsonb) RETURNING id::text`,
      [BRANCH, itemId],
    );
    const poisonId = poison.rows[0]?.id;
    await waitFor('poisoned row published', async () => {
      const result = await owner.query<{ published_at: Date | null }>(
        'SELECT published_at FROM outbox_events WHERE id = $1',
        [poisonId],
      );
      return result.rows[0]?.published_at ? true : null;
    });
    const dlq = await waitFor('DLQ entry', async () => {
      const length = await redis.xlen('rms:events:dlq');
      return length > 0 ? length : null;
    });
    expect(dlq).toBeGreaterThan(0);
  }, 90_000);

  it('replays a consumer group without duplicating the inventory ledger', async () => {
    const before = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM inventory_movements
       WHERE movement_type = 'sale' AND reference->>'order_id' IS NOT NULL`,
    );

    const stopping = workerProcess;
    stopping?.kill();
    if (stopping) {
      await Promise.race([
        once(stopping, 'exit'),
        new Promise((resolve) => setTimeout(resolve, 3_000)),
      ]);
    }
    await redis.xgroup('DESTROY', 'rms:events', 'worker-inventory').catch(() => undefined);
    if (!replayFromId) throw new Error('order.fired stream id was not captured');
    // Replay only the events this consumer already processed (not the whole
    // Phase 2 history): the group starts at the test's own order.fired.
    await redis.xgroup('CREATE', 'rms:events', 'worker-inventory', `${replayFromId}-0`, 'MKSTREAM');

    workerProcess = spawn(process.execPath, ['dist/main.js'], {
      cwd: WORKER_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        WORKER_METRICS_PORT: String(WORKER_PORT),
        WORKER_STREAM_START_ID: '0',
        OUTBOX_POLL_MS: '100',
        PRINTER_ENDPOINTS: '',
        NOTIFY_SINK: 'noop',
        RETENTION_ENABLED: 'false',
        DLQ_MAX_ATTEMPTS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    workerProcess.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[worker2] ${chunk}`));
    await waitForHttp(`http://127.0.0.1:${WORKER_PORT}/health`);

    await waitFor('replay to be acknowledged as duplicate', async () => {
      const response = await fetch(`http://127.0.0.1:${WORKER_PORT}/metrics`);
      const text = await response.text();
      return text.includes(
        'rms_worker_events_total{consumer="inventory-deduct",outcome="duplicate"}',
      )
        ? true
        : null;
    });

    const after = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM inventory_movements
       WHERE movement_type = 'sale' AND reference->>'order_id' IS NOT NULL`,
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  }, 90_000);
});
