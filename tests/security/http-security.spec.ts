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
 * HTTP security gates (TEC-09, ADR-004): RBAC denial, cross-branch IDOR,
 * stale guest-token replay and /g rate limiting.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

const BRANCH_1 = '00000000-0000-4000-8000-000000000011';

async function api<T = Record<string, unknown>>(
  route: string,
  options: { token?: string; method?: string; body?: unknown; key?: string } = {},
): Promise<{ status: number; body: T; headers: Headers }> {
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
  return { status: response.status, body: body as T, headers: response.headers };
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

describe.skipIf(!enabled)('HTTP security gates', () => {
  let child: ChildProcess;
  let owner: Client;
  let manager: string;
  let waiter: string;

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'false',
        SOCKET_CONSUMER_GROUP: 'api-sockets-security',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      if (!text.includes('Nest')) process.stderr.write(text);
    });
    await waitForHealth();

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    manager = await login('manager@demo.rms');
    waiter = await login('waiter@demo.rms');
  }, 60_000);

  afterAll(async () => {
    await owner?.end().catch(() => undefined);
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3000))]);
    }
  });

  async function login(email: string): Promise<string> {
    const result = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email, password: 'demo1234!' },
    });
    expect(result.status).toBe(200);
    return result.body.access_token;
  }

  async function guestSession(qrToken: string): Promise<string> {
    const result = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: qrToken },
    });
    expect(result.status).toBe(201);
    return result.body.session_token;
  }

  it('denies a waiter token on the admin surface', async () => {
    const result = await api('/a/branches', { token: waiter });
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ type: expect.stringContaining('forbidden'), status: 403 });
  });

  it('rejects a branch-scoped token touching another branch (IDOR)', async () => {
    const switched = await api<{ session_token: string; branch_id: string }>(
      `/a/branches/${BRANCH_1}/switch`,
      { token: manager },
    );
    expect(switched.status).toBe(200);
    expect(switched.body.branch_id).toBe(BRANCH_1);

    const foreignLine = await owner.query<{ id: string }>(
      `SELECT oi.id
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.order_no LIKE 'B2-%'
       LIMIT 1`,
    );
    const lineId = foreignLine.rows[0]?.id;
    expect(lineId).toBeTruthy();

    const bump = await api(`/s/kds/lines/${lineId}/bump`, {
      method: 'POST',
      token: switched.body.session_token,
    });
    expect(bump.status).toBe(404);
  });

  it('invalidates a guest token once the table returns to available', async () => {
    const token = await guestSession('qr-branch-1-t08');
    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', { token });
    const item = menu.body.items[0];
    if (!item) throw new Error('menu is empty');
    const detail = await api<{
      modifier_groups: Array<{ modifiers: Array<{ id: string; is_default: boolean }> }>;
    }>(`/g/menu/items/${item.id}`, { token });
    const modifierIds = detail.body.modifier_groups.map((group) => {
      const pick = group.modifiers.find((m) => m.is_default) ?? group.modifiers[0];
      if (!pick) throw new Error('modifier group is empty');
      return pick.id;
    });

    const order = await api<{ order: { id: string } }>('/g/orders', {
      method: 'POST',
      token,
      key: randomUUID(),
      body: {
        items: [{ menu_item_id: item.id, qty: 1, modifier_ids: modifierIds }],
        allergy_flags: [],
      },
    });
    expect(order.status).toBe(201);

    const table = await owner.query<{ id: string }>(
      `SELECT id FROM restaurant_tables WHERE qr_token = 'qr-branch-1-t08'`,
    );
    const tableId = table.rows[0]?.id;
    expect(tableId).toBeTruthy();

    const patched = await api(`/s/tables/${tableId}`, {
      method: 'PATCH',
      token: manager,
      body: { status: 'available' },
      // branch scope comes from the token; manager carries both branches
    });
    expect(patched.status).toBe(200);

    const replay = await api(`/g/orders/${order.body.order.id}`, { token });
    expect(replay.status).toBe(401);
  });

  it('rate limits /g/* and returns Retry-After', async () => {
    const token = await guestSession('qr-branch-1-t07');
    let limited: { status: number; headers: Headers } | null = null;

    for (let attempt = 0; attempt < 65; attempt += 1) {
      const result = await api('/g/menu', { token });
      if (result.status === 429) {
        limited = { status: result.status, headers: result.headers };
        break;
      }
    }

    expect(limited).not.toBeNull();
    expect(Number(limited?.headers.get('retry-after') ?? 0)).toBeGreaterThan(0);
  });

  it('scopes internal routes to the service token', async () => {
    const token = await guestSession('qr-branch-1-t06');
    const denied = await api(`/i/cart?guest_session_id=${randomUUID()}`, {
      token,
    });
    expect(denied.status).toBe(401);

    const humanHelp = await api('/i/human-help', {
      method: 'POST',
      token: process.env.INTERNAL_SERVICE_TOKEN,
      body: { guest_session_id: '00000000-0000-4000-8000-000000000000' },
    });
    expect(humanHelp.status).toBe(404);
  });

  it('scopes the voice bridge to the service token and validates its body', async () => {
    const anonymous = await api('/i/voice/sessions', { method: 'POST', body: {} });
    expect(anonymous.status).toBe(401);

    const guest = await guestSession('qr-branch-1-t05');
    const guestDenied = await api('/i/voice/sessions', {
      method: 'POST',
      token: guest,
      body: { guest_token: guest },
    });
    expect(guestDenied.status).toBe(401);

    const invalid = await api('/i/voice/sessions', {
      method: 'POST',
      token: process.env.INTERNAL_SERVICE_TOKEN,
      body: {},
    });
    expect(invalid.status).toBe(400);

    const missing = await api(`/i/voice/sessions/${randomUUID()}/menu-context`, {
      token: process.env.INTERNAL_SERVICE_TOKEN,
    });
    expect(missing.status).toBe(404);
  });
});
