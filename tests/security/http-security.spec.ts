import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADMIN_ROLES,
  ROLES,
  roleHasPermission,
  type RoleKey,
} from '../../packages/shared-types/src/index.js';
import {
  HONO_ROUTE_POLICIES,
  routeKey,
  type HonoRoutePolicy,
} from '../../services/api/src/hono/route-manifest.js';

/**
 * HTTP security gates (TEC-09, ADR-004, docs/security §7.3).
 *
 * Two layers:
 * 1. A complete `(role, endpoint)` matrix driven by `route-manifest.ts`. Every
 *    route × actor pair has an explicit expected outcome: allow, or deny with
 *    401/403. A new route without a manifest entry fails `pnpm test` (parity
 *    spec); a route whose guard does not match its manifest policy fails here.
 * 2. The documented abuse probes: cross-branch IDOR, stale guest tokens, `/g`
 *    rate limiting and service-token scoping.
 *
 * The suite targets the Hono entrypoint (`dist/hono/main.js`) because it is the
 * cutover target (ADR-010) and owns the route manifest.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

const BRANCH_1 = '00000000-0000-4000-8000-000000000011';
const ROUTE_NOT_FOUND_DETAIL = 'The requested route does not exist.';
const ROUTE_NOT_FOUND_TYPE = 'https://rms.example/errors/not-found';

type Credential = 'anonymous' | 'guest' | 'staff' | 'service';

interface Actor {
  name: string;
  credential: Credential;
  token?: string;
  role?: RoleKey;
}

interface MatrixViolation {
  actor: string;
  route: string;
  expected: 'allow' | 'deny';
  status: number;
  detail?: string;
}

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

/** Substitutes UUID path params so the request reaches authorization, not parsing. */
function concretePath(template: string): string {
  return template.replace(/:([a-zA-Z]+)/g, (_match, name: string) =>
    name === 'key' ? 'demo_key' : BRANCH_1,
  );
}

function requestBody(route: HonoRoutePolicy): unknown {
  return route.method === 'GET' || route.method === 'DELETE' ? undefined : {};
}

/**
 * The single source of truth for "may this actor call this route?" — derived
 * from the manifest surface and the default role → permission map that seeds
 * `role_permissions` (docs/security §3).
 */
function expectedOutcome(route: HonoRoutePolicy, actor: Actor): 'allow' | 'deny' {
  switch (route.surface) {
    case 'public':
    case 'webhook':
      return 'allow';
    case 'guest':
      return actor.credential === 'guest' ? 'allow' : 'deny';
    case 'internal':
      return actor.credential === 'service' ? 'allow' : 'deny';
    case 'staff':
    case 'admin': {
      if (actor.credential !== 'staff' || !actor.role) return 'deny';
      if (route.permission) {
        return roleHasPermission(actor.role, route.permission) ? 'allow' : 'deny';
      }
      if (route.surface === 'admin') {
        return ADMIN_ROLES.includes(actor.role) ? 'allow' : 'deny';
      }
      return 'allow';
    }
    default: {
      const exhaustive: never = route.surface;
      throw new Error(`Unhandled surface ${String(exhaustive)}`);
    }
  }
}

function describeViolation(
  actor: Actor,
  route: HonoRoutePolicy,
  expected: 'allow' | 'deny',
  result: { status: number; body: unknown },
): MatrixViolation | null {
  const body = result.body as { detail?: unknown; type?: unknown } | null;
  const detail = typeof body?.detail === 'string' ? body.detail : undefined;

  if (expected === 'deny') {
    return result.status === 401 || result.status === 403
      ? null
      : { actor: actor.name, route: routeKey(route), expected, status: result.status, detail };
  }

  // "Allowed" means the authorization layer let the request through. The handler
  // may still reject the placeholder payload (400/404/409), but it must never be
  // refused by authn/authz and must never fall through to the route-level 404.
  const refused = result.status === 401 || result.status === 403;
  const routeMissing = result.status === 404 && detail === ROUTE_NOT_FOUND_DETAIL;
  if (!refused && !routeMissing) return null;
  return {
    actor: actor.name,
    route: routeKey(route),
    expected,
    status: result.status,
    detail: routeMissing ? ROUTE_NOT_FOUND_TYPE : detail,
  };
}

describe('route policy manifest', () => {
  const keys = HONO_ROUTE_POLICIES.map(routeKey);

  it('has no duplicate method/path pairs', () => {
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('defines an outcome for every actor × endpoint pair', () => {
    const actors: Actor[] = [
      { name: 'anonymous', credential: 'anonymous' },
      { name: 'guest', credential: 'guest' },
      { name: 'service', credential: 'service' },
      ...ROLES.map((role) => ({ name: role, credential: 'staff' as const, role })),
    ];

    for (const route of HONO_ROUTE_POLICIES) {
      for (const actor of actors) {
        expect(['allow', 'deny']).toContain(expectedOutcome(route, actor));
      }
    }
  });

  it('keeps admin routes without a permission manager-only', () => {
    const managerOnly = HONO_ROUTE_POLICIES.filter(
      (route) => route.surface === 'admin' && !route.permission,
    ).map(routeKey);
    expect(managerOnly).toEqual(['GET /a/branches', 'GET /a/branches/:id/switch']);
  });
});

describe.skipIf(!enabled)('HTTP security gates', () => {
  let child: ChildProcess;
  let owner: Client;
  const actors = new Map<string, Actor>();

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'false',
        HONO_SOCKET_EMITTER: 'false',
        SOCKET_CONSUMER_GROUP: 'api-sockets-security',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    await waitForHealth();

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    actors.set('anonymous', { name: 'anonymous', credential: 'anonymous' });

    for (const role of ROLES) {
      const token = await login(`${role}@demo.rms`);
      actors.set(role, { name: role, credential: 'staff', role, token });
    }

    const guest = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    expect(guest.status).toBe(201);
    actors.set('guest', {
      name: 'guest',
      credential: 'guest',
      token: guest.body.session_token,
    });

    const serviceToken = process.env.INTERNAL_SERVICE_TOKEN;
    if (!serviceToken) throw new Error('INTERNAL_SERVICE_TOKEN is required');
    actors.set('service', { name: 'service', credential: 'service', token: serviceToken });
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

  function actor(name: string): Actor {
    const found = actors.get(name);
    if (!found) throw new Error(`Unknown actor ${name}`);
    return found;
  }

  it('denies a waiter token on the admin surface', async () => {
    const result = await api('/a/branches', { token: actor('waiter').token });
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ type: expect.stringContaining('forbidden'), status: 403 });
  });

  it('rejects a branch-scoped token touching another branch (IDOR)', async () => {
    const switched = await api<{ session_token: string; branch_id: string }>(
      `/a/branches/${BRANCH_1}/switch`,
      { token: actor('manager').token },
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
      token: actor('manager').token,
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

  it('enforces every role × endpoint pair from the route manifest', async () => {
    const violations: MatrixViolation[] = [];

    // Deterministic order keeps failures readable and the guest session under
    // its 60 req/min budget (only the guest actor reaches the rate limiter).
    for (const name of ['anonymous', 'guest', 'service', ...ROLES] satisfies string[]) {
      const current = actor(name);
      for (const route of HONO_ROUTE_POLICIES) {
        const result = await api(concretePath(route.path), {
          method: route.method,
          token: current.token,
          body: requestBody(route),
        });
        const violation = describeViolation(
          current,
          route,
          expectedOutcome(route, current),
          result,
        );
        if (violation) violations.push(violation);
      }
    }

    expect(
      violations,
      `authorization drifted from the route manifest:\n${violations
        .map(
          (v) => `${v.actor} ${v.route} expected=${v.expected} got=${v.status} ${v.detail ?? ''}`,
        )
        .join('\n')}`,
    ).toEqual([]);
  }, 180_000);
});
