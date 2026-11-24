import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Stage 4 slice: Hono owns health, QR bootstrap and the guest menu read path.
 * Nest remains the DI container for the existing Prisma/RLS services until the
 * remaining routers are ported.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3122;
const BASE = `http://127.0.0.1:${PORT}`;
const enabled = Boolean(process.env.DATABASE_URL ?? process.env.MIGRATE_DATABASE_URL);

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
  throw new Error('hono api slice did not become healthy');
}

async function api<T>(
  route: string,
  options: {
    token?: string;
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; body: T; headers: Headers }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...options.headers,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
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

describe.skipIf(!enabled)('Hono guest read slice', () => {
  let child: ChildProcess;

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[hono] ${chunk}`));
    await waitForHealth();
  }, 60_000);

  afterAll(async () => {
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3_000))]);
    }
  });

  it('bootstraps a guest session and serves the effective menu with ETag', async () => {
    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    expect(session.status).toBe(201);
    expect(session.body.session_token).toBeTruthy();

    const menu = await api<{ items: Array<{ id: string }>; etag: string; menu_version: number }>(
      '/g/menu',
      { token: session.body.session_token },
    );
    expect(menu.status).toBe(200);
    expect(menu.body.items.length).toBeGreaterThan(0);
    expect(menu.body.etag).toMatch(/^"menu:v\d+"$/);

    const cached = await api('/g/menu', {
      token: session.body.session_token,
      headers: { 'if-none-match': menu.body.etag },
    });
    expect(cached.status).toBe(304);
  });

  it('returns RFC 9457 problems for auth and validation failures', async () => {
    const unauthorized = await api('/g/menu');
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('content-type')).toContain('application/problem+json');
    expect(unauthorized.body).toMatchObject({ status: 401, title: 'Unauthorized' });

    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    const invalid = await api('/g/menu/items/not-a-uuid', {
      token: session.body.session_token,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toMatchObject({ status: 400, title: 'Invalid request' });
  });

  it('serves staff, guest ordering, admin and the internal cart/voice bridge', async () => {
    const login = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'waiter@demo.rms', password: 'demo1234!' },
    });
    expect(login.status).toBe(200);
    expect(login.body.access_token).toBeTruthy();

    const me = await api<{ id: string; permissions: string[] }>('/s/me', {
      token: login.body.access_token,
    });
    expect(me.status).toBe(200);
    expect(me.body.id).toBeTruthy();

    const floor = await api<{ tables: unknown[] }>('/s/floor', {
      token: login.body.access_token,
    });
    expect(floor.status).toBe(200);

    const chefLogin = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'chef@demo.rms', password: 'demo1234!' },
    });
    const tickets = await api<{ tickets: unknown[] }>('/s/kds/tickets', {
      token: chefLogin.body.access_token,
    });
    expect(tickets.status).toBe(200);
    expect(Array.isArray(tickets.body.tickets)).toBe(true);

    const guest = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    const decoded = JSON.parse(
      Buffer.from(guest.body.session_token.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as { sid: string };
    const serviceToken = process.env.INTERNAL_SERVICE_TOKEN;
    if (!serviceToken) throw new Error('INTERNAL_SERVICE_TOKEN is required');

    const cart = await api<{ guest_session_id: string }>(
      `/i/cart?guest_session_id=${decoded.sid}`,
      { token: serviceToken },
    );
    expect(cart.status).toBe(200);
    expect(cart.body.guest_session_id).toBe(decoded.sid);

    const cartSession = await api<{ guest_session_id: string }>(
      `/i/cart/session?guest_session_id=${decoded.sid}`,
      { token: serviceToken },
    );
    expect(cartSession.status).toBe(200);

    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: guest.body.session_token,
    });
    const itemId =
      menu.body.items.find((item) => item.slug === 'chicken-tikka')?.id ?? menu.body.items[0]?.id;
    if (!itemId) throw new Error('seeded menu has no items');
    const added = await api<{ items: unknown[] }>('/i/cart/items', {
      method: 'POST',
      token: serviceToken,
      body: {
        guest_session_id: decoded.sid,
        menu_item_id: itemId,
        qty: 1,
        modifier_ids: [],
      },
    });
    expect(added.status).toBe(201);
    expect(Array.isArray(added.body.items)).toBe(true);

    const order = await api<{ order: { id: string; order_no: string } }>('/g/orders', {
      method: 'POST',
      token: guest.body.session_token,
      body: { items: [{ menu_item_id: itemId, qty: 1 }] },
    });
    expect(order.status).toBe(201);
    expect(order.body.order.order_no).toMatch(/.+-\d{4}$/);

    const orderDetail = await api<{ order: { id: string } }>(`/g/orders/${order.body.order.id}`, {
      token: guest.body.session_token,
    });
    expect(orderDetail.status).toBe(200);

    const payOptions = await api<{ methods: unknown[]; amount_due: string }>(
      `/g/orders/${order.body.order.id}/pay/options`,
      { token: guest.body.session_token },
    );
    expect(payOptions.status).toBe(200);

    const branchInfo = await api<{ persona_name: string | null }>('/g/branch-info', {
      token: guest.body.session_token,
    });
    expect(branchInfo.status).toBe(200);

    const manager = await api<{
      access_token: string;
      staff: { branch_ids: string[] };
    }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'manager@demo.rms', password: 'demo1234!' },
    });
    const managerToken = manager.body.access_token;
    const branchId = manager.body.staff.branch_ids[0];
    if (!branchId) throw new Error('manager has no branch');

    const branches = await api<{ branches: Array<{ id: string }> }>('/a/branches', {
      token: managerToken,
    });
    expect(branches.status).toBe(200);

    const adminMenu = await api<{ items: unknown[] }>('/a/menu/items', {
      token: managerToken,
    });
    expect(adminMenu.status).toBe(200);

    const branchMenu = await api<{ items: unknown[] }>(`/a/branches/${branchId}/menu`, {
      token: managerToken,
    });
    expect(branchMenu.status).toBe(200);

    const qrSheet = await api<{ url: string }>(`/a/branches/${branchId}/qr-sheet?format=svg`, {
      token: managerToken,
    });
    expect(qrSheet.status).toBe(200);
    expect(qrSheet.body.url).toMatch(/^data:image\/svg\+xml/);

    const settings = await api<{ settings: unknown[] }>('/a/settings', {
      token: managerToken,
    });
    expect(settings.status).toBe(200);

    const rbac = await api<{ roles: unknown[] }>('/a/rbac/roles', {
      token: managerToken,
    });
    expect(rbac.status).toBe(200);

    const switched = await api<{ session_token: string; branch_id: string }>(
      `/a/branches/${branchId}/switch`,
      { token: managerToken },
    );
    expect(switched.status).toBe(200);
    expect(switched.body.branch_id).toBe(branchId);

    const inventory = await api<{ levels: unknown[] }>(`/a/branches/${branchId}/inventory`, {
      token: managerToken,
    });
    expect(inventory.status).toBe(200);

    const movements = await api<{ movements: unknown[] }>(
      `/a/branches/${branchId}/inventory/movements?limit=5`,
      { token: managerToken },
    );
    expect(movements.status).toBe(200);

    const recipes = await api<{ recipes: unknown[] }>('/a/recipes', { token: managerToken });
    expect(recipes.status).toBe(200);

    const ingredients = await api<{ ingredients: unknown[] }>('/a/recipes/ingredients', {
      token: managerToken,
    });
    expect(ingredients.status).toBe(200);

    const suppliers = await api<{ suppliers: unknown[] }>('/a/suppliers', {
      token: managerToken,
    });
    expect(suppliers.status).toBe(200);

    const guests = await api<{ data: unknown[] }>('/a/guests?limit=5', {
      token: managerToken,
    });
    expect(guests.status).toBe(200);

    const reservations = await api<{ reservations: unknown[] }>(
      `/a/branches/${branchId}/reservations`,
      { token: managerToken },
    );
    expect(reservations.status).toBe(200);

    const sales = await api<{ rows: unknown[] }>(`/a/branches/${branchId}/reports/sales?by=item`, {
      token: managerToken,
    });
    expect(sales.status).toBe(200);

    const reviewsList = await api<{ reviews: unknown[] }>(`/a/branches/${branchId}/reviews`, {
      token: managerToken,
    });
    expect(reviewsList.status).toBe(200);

    const staffList = await api<{ staff: unknown[] }>('/a/staff', { token: managerToken });
    expect(staffList.status).toBe(200);

    const timeclock = await api<unknown>('/s/timeclock', { token: managerToken });
    expect(timeclock.status).toBe(200);

    const integrations = await api<unknown>(`/a/integrations?branch_id=${branchId}`, {
      token: managerToken,
    });
    expect(integrations.status).toBe(200);

    const managerFloor = await api<{ zones: unknown[] }>('/s/floor', {
      token: managerToken,
    });
    expect(managerFloor.status).toBe(200);
    const plan = await api<unknown>(`/a/branches/${branchId}/floor`, {
      method: 'PUT',
      token: managerToken,
      body: { zones: managerFloor.body.zones },
    });
    expect(plan.status).toBe(200);

    const voice = await api<{ session_id: string; branch_id: string }>('/i/voice/sessions', {
      method: 'POST',
      token: serviceToken,
      body: { guest_token: guest.body.session_token, locale: 'en' },
    });
    expect(voice.status).toBe(201);
    expect(voice.body.session_id).toBeTruthy();
  });
});
