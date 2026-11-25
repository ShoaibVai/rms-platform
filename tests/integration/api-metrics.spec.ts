import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io as ioClient } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RealtimeEnvelope } from '../../packages/shared-types/src/index.js';

/**
 * AGENTS §5D: commit → Socket.IO delivery is measured as
 * `socket_delivery_seconds` and the API exposes `/metrics` for Prometheus.
 *
 * The live test uses the default API entrypoint (`dist/hono/main.js`) with the relay
 * enabled and a real QR order, so the measured path is outbox commit → relay →
 * stream → emitter → socket, exactly as in production. It never writes to
 * `rms:events` directly: stream IDs must stay compatible with the relay's
 * outbox-id sequence.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3125;
const BASE = `http://127.0.0.1:${PORT}`;
const BRANCH = '00000000-0000-4000-8000-000000000011';
const PROBE_TABLE = '00000000-0000-4000-8000-000000000401';

const DATABASE = Boolean(process.env.DATABASE_URL ?? process.env.MIGRATE_DATABASE_URL);

const RULES = readFileSync(path.join(ROOT, 'infra/prometheus-rules.yml'), 'utf8');
const PROMETHEUS = readFileSync(path.join(ROOT, 'infra/prometheus.yml'), 'utf8');

const KNOWN_SERIES = new Set([
  'rms_outbox_pending',
  'rms_events_dlq_length',
  'socket_delivery_seconds_bucket',
  'socket_delivery_total',
  'rms_outbox_published_total',
]);

const EXPRESSION_KEYWORDS = new Set([
  'sum',
  'rate',
  'by',
  'le',
  'and',
  'or',
  'on',
  'histogram_quantile',
  'absent',
]);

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

async function api<T = Record<string, unknown>>(
  route: string,
  options: { token?: string; method?: string; body?: unknown; key?: string } = {},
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
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body: body as T };
}

function waitForEvent(socket: Socket, type: string, timeoutMs = 15_000): Promise<RealtimeEnvelope> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('event', handler);
      reject(new Error(`timed out waiting for ${type}`));
    }, timeoutMs);
    const handler = (message: RealtimeEnvelope): void => {
      if (message.type !== type) return;
      clearTimeout(timer);
      socket.off('event', handler);
      resolve(message);
    };
    socket.on('event', handler);
  });
}

describe('prometheus configuration', () => {
  it('loads the rules file and mounts it in compose', () => {
    expect(PROMETHEUS).toContain('rule_files:');
    expect(PROMETHEUS).toContain('/etc/prometheus/rules.yml');
    const compose = readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('./infra/prometheus-rules.yml:/etc/prometheus/rules.yml:ro');
  });

  it('alerts only on series the services actually expose', () => {
    const expressions = [...RULES.matchAll(/^\s+expr:\s*(.+)$/gm)].map((match) => match[1] ?? '');
    expect(expressions.length).toBeGreaterThanOrEqual(3);

    for (const expression of expressions) {
      const cleaned = expression.replace(/\b\d+[smhd]\b/g, ' ').replace(/\d+(?:\.\d+)?/g, ' ');
      const identifiers = (cleaned.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? []).filter(
        (token) => !EXPRESSION_KEYWORDS.has(token),
      );
      expect(identifiers.length).toBeGreaterThan(0);
      for (const identifier of identifiers) {
        expect(
          KNOWN_SERIES.has(identifier),
          `${identifier} in "${expression}" is not an exposed metric`,
        ).toBe(true);
      }
    }
  });
});

describe.skipIf(!DATABASE)('socket delivery metric', () => {
  let child: ChildProcess;
  let socket: Socket | undefined;
  const group = `api-sockets-metrics-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'true',
        HONO_SOCKET_EMITTER: 'true',
        SOCKET_CONSUMER_GROUP: group,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    await waitForHealth();
  }, 60_000);

  afterAll(async () => {
    socket?.disconnect();
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3000))]);
    }
  });

  it('records a delivery after a real order and serves /metrics', async () => {
    const login = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'manager@demo.rms', password: 'demo1234!' },
    });
    expect(login.status).toBe(200);

    socket = ioClient(`${BASE}/staff`, {
      auth: { token: login.body.access_token },
      transports: ['websocket'],
      reconnection: false,
      timeout: 5_000,
    });
    await new Promise<void>((resolve, reject) => {
      socket?.once('connect', () => resolve());
      socket?.once('connect_error', (error) => reject(error));
    });

    // Socket.IO fires `connect` before the server finishes authentication and
    // room joins (ADR-002). Prove membership with a real branch event instead of
    // sleeping: move a spare table through a valid transition and wait for its
    // dispatch to this socket.
    const floor = await api<{ zones: Array<{ tables: Array<{ id: string; status: string }> }> }>(
      '/s/floor',
      { token: login.body.access_token },
    );
    const probe = floor.body.zones
      .flatMap((zone) => zone.tables)
      .find((table) => table.id === PROBE_TABLE);
    if (!probe) throw new Error('probe table missing from the floor plan');
    const nextStatus = probe.status === 'available' ? 'occupied' : 'available';

    let joinedRoom = false;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const joined = waitForEvent(socket, 'table.status_changed', 500).then(
        () => true,
        () => false,
      );
      const patch = await api(`/s/tables/${PROBE_TABLE}`, {
        method: 'PATCH',
        token: login.body.access_token,
        body: { status: nextStatus },
      });
      expect(patch.status).toBe(200);
      if (await joined) {
        joinedRoom = true;
        break;
      }
    }
    expect(joinedRoom, 'staff socket joined the branch room').toBe(true);
    await api(`/s/tables/${PROBE_TABLE}`, {
      method: 'PATCH',
      token: login.body.access_token,
      body: { status: 'available' },
    });

    // The emitter replays the stream on startup, so subscribe to every delivery
    // and wait for the event that matches *this* order instead of the first
    // `order.placed` (which may be a replayed historical ticket).
    const delivered: RealtimeEnvelope[] = [];
    socket.on('event', (message: RealtimeEnvelope) => delivered.push(message));

    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    expect(session.status).toBe(201);
    const guestToken = session.body.session_token;

    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: guestToken,
    });
    const item =
      menu.body.items.find((entry) => entry.slug === 'chicken-biryani') ?? menu.body.items[0];
    if (!item) throw new Error('menu is empty');
    const detail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${item.id}`, { token: guestToken });
    const modifierIds = detail.body.modifier_groups.map((group) => {
      const pick = group.modifiers.find((modifier) => modifier.is_default) ?? group.modifiers[0];
      if (!pick) throw new Error('modifier group is empty');
      return pick.id;
    });

    const order = await api<{ order: { id: string } }>('/g/orders', {
      method: 'POST',
      token: guestToken,
      key: randomUUID(),
      body: { items: [{ menu_item_id: item.id, qty: 1, modifier_ids: modifierIds }] },
    });
    expect(order.status).toBe(201);

    const deadline = Date.now() + 15_000;
    let event: RealtimeEnvelope | undefined;
    while (Date.now() < deadline) {
      event = delivered.find(
        (candidate) =>
          candidate.type === 'order.placed' &&
          (candidate.payload as { order_id?: string }).order_id === order.body.order.id,
      );
      if (event) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(event, 'order.placed delivered for the test order').toBeTruthy();
    expect(event?.branch_id).toBe(BRANCH);

    const scrape = await fetch(`${BASE}/metrics`);
    expect(scrape.status).toBe(200);
    expect(scrape.headers.get('content-type')).toContain('text/plain');
    const text = await scrape.text();

    expect(text).toContain('# TYPE socket_delivery_seconds histogram');
    expect(text).toMatch(/socket_delivery_seconds_count\{namespace="\/staff"\} [1-9]/);
    expect(text).toMatch(/socket_delivery_seconds_bucket\{namespace="\/staff",le="0\.45"\} [1-9]/);
    expect(text).toMatch(/socket_delivery_total\{namespace="\/staff"\} [1-9]/);
  }, 60_000);
});
