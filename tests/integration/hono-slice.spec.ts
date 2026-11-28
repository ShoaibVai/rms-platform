import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as ioClient } from 'socket.io-client';
import type { Socket } from 'socket.io-client';

/**
 * Hono owns the HTTP layer; Nest remains only the DI container for the existing
 * Drizzle/RLS services.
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

/**
 * Opens a namespace and reports whether the server kept the connection. The
 * gateways authenticate inside the connection handler, so a rejected handshake
 * shows up as a disconnect shortly after `connect`.
 */
async function socketStaysConnected(
  namespace: string,
  auth: Record<string, unknown>,
): Promise<boolean> {
  const socket: Socket = ioClient(`${BASE}${namespace}`, {
    auth,
    transports: ['websocket'],
    reconnection: false,
    timeout: 5_000,
  });
  await new Promise<void>((resolve) => {
    const done = (): void => resolve();
    socket.once('connect', done);
    socket.once('connect_error', done);
    setTimeout(done, 2_000);
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const connected = socket.connected;
  socket.disconnect();
  return connected;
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
        HONO_SOCKET_EMITTER: 'false',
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

    const qrSheet = await api<{ url: string; tables: Array<{ qr_url: string }> }>(
      `/a/branches/${branchId}/qr-sheet?format=svg`,
      { token: managerToken },
    );
    expect(qrSheet.status).toBe(200);
    expect(qrSheet.body.url).toMatch(/^data:image\/svg\+xml/);
    // MGT-16 / UI-31: the QR must open the guest PWA on the requested origin,
    // not a hardcoded `rms.local` host.
    expect(qrSheet.body.tables[0]?.qr_url).toMatch(/^https?:\/\/[^/]+\/guest\/\?table=/);

    const settings = await api<{ settings: unknown[] }>('/a/settings', {
      token: managerToken,
    });
    expect(settings.status).toBe(200);

    const rbac = await api<{ roles: unknown[] }>('/a/rbac/roles', {
      token: managerToken,
    });
    expect(rbac.status).toBe(200);

    // Ported settings writes (Drizzle upsert / role-matrix replace + audit).
    const admin = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'admin@demo.rms', password: 'demo1234!' },
    });
    expect(admin.status).toBe(200);

    const putSetting = await api<{ key: string; value: unknown }>('/a/settings/demo.integration', {
      method: 'PUT',
      token: admin.body.access_token,
      body: { value: { enabled: true } },
    });
    expect(putSetting.status).toBe(200);
    expect(putSetting.body).toEqual({ key: 'demo.integration', value: { enabled: true } });

    const afterSetting = await api<{ settings: Array<{ key: string; value: unknown }> }>(
      '/a/settings',
      { token: managerToken },
    );
    expect(afterSetting.body.settings).toContainEqual({
      key: 'demo.integration',
      value: { enabled: true },
    });

    // Ported tenancy write path (Drizzle update + audit), idempotent on purpose.
    const patchedBranch = await api<{ id: string; is_active: boolean }>(`/a/branches/${branchId}`, {
      method: 'PATCH',
      token: admin.body.access_token,
      body: { is_active: true },
    });
    expect(patchedBranch.status).toBe(200);
    expect(patchedBranch.body).toMatchObject({ id: branchId, is_active: true });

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

    const ingredients = await api<{ ingredients: Array<{ id: string }> }>(
      '/a/recipes/ingredients',
      {
        token: managerToken,
      },
    );
    expect(ingredients.status).toBe(200);

    // Ported write path (Drizzle): saving a recipe recomputes plate cost/margin
    // and writes the audit row in the same transaction.
    const adminItems = await api<Array<{ id: string; slug: string }>>('/a/menu/items', {
      token: managerToken,
    });
    const recipeItem =
      adminItems.body.find((item) => item.slug === 'chicken-tikka') ?? adminItems.body[0];
    const ingredientId = ingredients.body.ingredients[0]?.id;
    if (!recipeItem || !ingredientId) throw new Error('seed has no recipe fixtures');

    const putRecipe = await api<{
      menu_item_id: string;
      plate_cost: string;
      margin: string;
      yield_portions: number;
      items: unknown[];
    }>(`/a/recipes/${recipeItem.id}`, {
      method: 'PUT',
      token: managerToken,
      body: {
        yield_portions: 2,
        items: [{ ingredient_id: ingredientId, qty_per_portion: '0.5000' }],
      },
    });
    expect(putRecipe.status).toBe(200);
    expect(putRecipe.body).toMatchObject({ menu_item_id: recipeItem.id, yield_portions: 2 });
    expect(putRecipe.body.plate_cost).toMatch(/^\d+\.\d{2}$/);
    expect(putRecipe.body.margin).toMatch(/^-?\d+\.\d{2}$/);
    expect(putRecipe.body.items).toHaveLength(1);

    const suppliers = await api<{ suppliers: unknown[] }>('/a/suppliers', {
      token: managerToken,
    });
    expect(suppliers.status).toBe(200);

    // Ported procurement write path (Drizzle): supplier → PO → goods receipt.
    const supplier = await api<{ id: string; name: string }>('/a/suppliers', {
      method: 'POST',
      token: managerToken,
      body: { name: `Integration Supplier ${randomUUID().slice(0, 8)}` },
    });
    expect(supplier.status).toBe(201);

    const purchaseOrder = await api<{ id: string; total: string; status: string }>(
      `/a/branches/${branchId}/purchase-orders`,
      {
        method: 'POST',
        token: managerToken,
        body: {
          supplier_id: supplier.body.id,
          items: [{ ingredient_id: ingredientId, qty_ordered: '2.000', unit_cost: '10.0000' }],
        },
      },
    );
    expect(purchaseOrder.status).toBe(201);
    expect(purchaseOrder.body).toMatchObject({ total: '20.00', status: 'sent' });

    const received = await api<{ id: string; status: string }>(
      `/a/branches/${branchId}/purchase-orders/${purchaseOrder.body.id}/receive`,
      {
        method: 'POST',
        token: managerToken,
        body: { items: [{ ingredient_id: ingredientId, qty_received: '2.000' }] },
      },
    );
    expect(received.status).toBe(200);
    expect(received.body).toMatchObject({ id: purchaseOrder.body.id, status: 'received' });

    const purchaseOrders = await api<{
      purchase_orders: Array<{ id: string; items: Array<{ qty_received: string }> }>;
    }>(`/a/branches/${branchId}/purchase-orders`, { token: managerToken });
    const listedPo = purchaseOrders.body.purchase_orders.find(
      (po) => po.id === purchaseOrder.body.id,
    );
    expect(listedPo?.items[0]?.qty_received).toBe('2.000');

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

    // Ported staffing write path (Drizzle): clock in → current → clock out.
    const clockIn = await api<{ entry_id: string; clock_out: string | null }>('/s/timeclock', {
      method: 'POST',
      token: managerToken,
      body: { action: 'in' },
    });
    expect(clockIn.status).toBe(200);
    expect(clockIn.body.clock_out).toBeNull();

    const currentEntry = await api<{ entry_id: string } | null>('/s/timeclock', {
      token: managerToken,
    });
    expect(currentEntry.body?.entry_id).toBe(clockIn.body.entry_id);

    const clockOut = await api<{ entry_id: string; clock_out: string | null }>('/s/timeclock', {
      method: 'POST',
      token: managerToken,
      body: { action: 'out' },
    });
    expect(clockOut.status).toBe(200);
    expect(clockOut.body.entry_id).toBe(clockIn.body.entry_id);
    expect(clockOut.body.clock_out).toBeTruthy();

    const today = new Date().toISOString().slice(0, 10);
    const payroll = await api<{ rows: unknown[]; totals: { hours: number; tips: string } }>(
      `/a/branches/${branchId}/payroll/preview?from=${today}&to=${today}`,
      { token: admin.body.access_token },
    );
    expect(payroll.status).toBe(200);
    expect(payroll.body.totals.hours).toBeGreaterThanOrEqual(0);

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

  it('replays the stored response for a repeated Idempotency-Key', async () => {
    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: session.body.session_token,
    });
    const itemId =
      menu.body.items.find((item) => item.slug === 'chicken-tikka')?.id ?? menu.body.items[0]?.id;
    if (!itemId) throw new Error('seeded menu has no items');

    const idempotencyKey = '2f4a6d1e-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
    const first = await api<{ order: { id: string } }>('/g/orders', {
      method: 'POST',
      token: session.body.session_token,
      headers: { 'idempotency-key': idempotencyKey },
      body: { items: [{ menu_item_id: itemId, qty: 1 }] },
    });
    expect(first.status).toBe(201);

    const replay = await api<{ order: { id: string } }>('/g/orders', {
      method: 'POST',
      token: session.body.session_token,
      headers: { 'idempotency-key': idempotencyKey },
      body: { items: [{ menu_item_id: itemId, qty: 1 }] },
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotent-replay')).toBe('true');
    expect(replay.body.order.id).toBe(first.body.order.id);
  });

  it('authorizes Socket.IO namespaces by token and role', async () => {
    const guest = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    const waiter = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'waiter@demo.rms', password: 'demo1234!' },
    });
    const chef = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'chef@demo.rms', password: 'demo1234!' },
    });
    const manager = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'manager@demo.rms', password: 'demo1234!' },
    });

    expect(await socketStaysConnected('/guest', { token: guest.body.session_token })).toBe(true);
    expect(await socketStaysConnected('/guest', { token: 'not-a-token' })).toBe(false);
    expect(await socketStaysConnected('/staff', { token: waiter.body.access_token })).toBe(true);
    expect(await socketStaysConnected('/kds', { token: waiter.body.access_token })).toBe(false);
    expect(await socketStaysConnected('/kds', { token: chef.body.access_token })).toBe(true);
    expect(await socketStaysConnected('/admin', { token: waiter.body.access_token })).toBe(false);
    expect(await socketStaysConnected('/admin', { token: manager.body.access_token })).toBe(true);
  });

  it('invites staff with a one-time password and a branch role', async () => {
    const admin = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'admin@demo.rms', password: 'demo1234!' },
    });
    const manager = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'manager@demo.rms', password: 'demo1234!' },
    });
    expect(admin.status).toBe(200);
    expect(manager.status).toBe(200);

    const matrix = await api<{ roles: Array<{ id: string; role: string }> }>('/a/rbac/roles', {
      token: admin.body.access_token,
    });
    const waiterRole = matrix.body.roles.find((role) => role.role === 'waiter');
    if (!waiterRole) throw new Error('waiter role missing');
    const branchId = '00000000-0000-4000-8000-000000000011';
    const body = {
      email: `invited-${randomUUID()}@demo.rms`,
      full_name: 'Invited Waiter',
      branch_ids: [branchId],
      role_id: waiterRole.id,
    };

    const forbidden = await api('/a/staff', {
      method: 'POST',
      token: manager.body.access_token,
      body,
    });
    expect(forbidden.status).toBe(403);

    const created = await api<{
      staff: { id: string; email: string; roles: Array<{ key: string }> };
      temporary_password: string;
    }>('/a/staff', { method: 'POST', token: admin.body.access_token, body });
    expect(created.status).toBe(201);
    expect(created.body.staff.email).toBe(body.email);
    expect(created.body.staff.roles[0]?.key).toBe('waiter');
    expect(created.body.temporary_password.length).toBeGreaterThanOrEqual(12);

    const login = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: body.email, password: created.body.temporary_password },
    });
    expect(login.status).toBe(200);
    const me = await api<{ role_keys: string[] }>('/s/me', { token: login.body.access_token });
    expect(me.body.role_keys).toContain('waiter');

    const duplicate = await api('/a/staff', {
      method: 'POST',
      token: admin.body.access_token,
      body,
    });
    expect(duplicate.status).toBe(409);
  });
});
