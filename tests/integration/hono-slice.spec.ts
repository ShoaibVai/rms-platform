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
});
