import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import WebSocket from 'ws';
import type { RawData } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Phase 3 exit gate (voice half): voice-gateway + api with fake providers.
 * Proves a live WS session writes voice_sessions/voice_turns through /i, pushes
 * cart deltas, sells out live, places a voice order and finalizes the funnel.
 *
 *   pnpm build && pnpm test:integration
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const VOICE_DIR = path.join(ROOT, 'services/voice-gateway');
const API_PORT = 3300;
const VOICE_PORT = 3301;
const VOICE_METRICS = 3302;
const BASE = `http://127.0.0.1:${API_PORT}`;

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl && process.env.INTERNAL_SERVICE_TOKEN);

interface Frame {
  type: string;
  [key: string]: unknown;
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

async function api<T>(
  route: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const response = await fetch(BASE + route, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${route} -> ${response.status}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function waitFor<T>(
  label: string,
  probe: () => Promise<T | null | undefined> | T | null | undefined,
  timeoutMs = 25_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null && value !== undefined && value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe.skipIf(!enabled)('voice pipeline (Phase 3 exit gate)', () => {
  let apiProcess: ChildProcess | null = null;
  let voiceProcess: ChildProcess | null = null;
  let owner: Client;
  let socket: WebSocket;
  let guestToken = '';
  let guestSessionId = '';
  let soldOutItemId = '';
  const frames: Frame[] = [];

  const waitFrame = (
    type: string,
    predicate: (frame: Frame) => boolean = () => true,
    timeoutMs = 25_000,
  ): Promise<Frame> =>
    waitFor(
      `frame ${type}`,
      () => frames.find((frame) => frame.type === type && predicate(frame)) ?? null,
      timeoutMs,
    );

  beforeAll(async () => {
    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    apiProcess = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(API_PORT),
        OUTBOX_RELAY_IN_API: 'true',
        SOCKET_CONSUMER_GROUP: `api-sockets-voice-test-${randomUUID().slice(0, 6)}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    apiProcess.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[api] ${chunk}`));
    await waitForHttp(`${BASE}/health`);

    voiceProcess = spawn(process.execPath, ['dist/main.js'], {
      cwd: VOICE_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        VOICE_WS_PORT: String(VOICE_PORT),
        VOICE_METRICS_PORT: String(VOICE_METRICS),
        API_INTERNAL_URL: `${BASE}/i`,
        VOICE_MENU_GROUP: `voice-menu-test-${randomUUID().slice(0, 6)}`,
        STT_PROVIDER: 'fake',
        TTS_PROVIDER: 'fake',
        LLM_PROVIDER: 'fake',
        FAKE_STT_TEXT: 'I would like one starter',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    voiceProcess.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[voice] ${chunk}`));
    await waitForHttp(`http://127.0.0.1:${VOICE_METRICS}/health`);

    const session = await api<{ session_token: string }>('/g/session', {
      method: 'POST',
      body: { qr_token: 'qr-branch-1-t09' },
    });
    guestToken = session.session_token;
    const decoded = JSON.parse(
      Buffer.from(guestToken.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as { sid: string };
    guestSessionId = decoded.sid;

    const menu = await api<{ items: Array<{ id: string; slug: string }> }>('/g/menu', {
      token: guestToken,
    });
    // Chicken tikka has only optional modifiers, so the fake agent can add it
    // without a required-group selection. Beef biryani is the live-86 target.
    soldOutItemId =
      menu.items.find((item) => item.slug === 'beef-biryani')?.id ?? menu.items[0]?.id ?? '';

    socket = new WebSocket(
      `ws://127.0.0.1:${VOICE_PORT}/voice/stream?token=${encodeURIComponent(guestToken)}&locale=en`,
    );
    socket.on('message', (data: RawData) => {
      try {
        frames.push(JSON.parse(data.toString()) as Frame);
      } catch {
        // binary/tts frame that is not JSON
      }
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });

    const ready = await waitFrame('session.ready');
    expect(ready.branch_id).toBeTruthy();
    expect(ready.persona).toBeTruthy();
  }, 90_000);

  afterAll(async () => {
    socket?.close();
    for (const child of [voiceProcess, apiProcess]) {
      if (child && !child.killed) {
        child.kill();
        await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3_000))]);
      }
    }
    await owner?.end().catch(() => undefined);
  });

  it('runs a turn, syncs the cart, sells out live, checks out and finalizes the session', async () => {
    socket.send(JSON.stringify({ type: 'text.input', text: 'I would like one starter' }));

    const cartFrame = await waitFrame('cart.delta', (frame) => {
      const cart = frame.cart as { items?: unknown[] } | undefined;
      return Array.isArray(cart?.items) && cart.items.length > 0;
    });
    expect((cartFrame.cart as { items: unknown[] }).items.length).toBeGreaterThan(0);

    await waitFrame('tts.audio', (frame) => frame.final === true);

    const sessionRow = await waitFor('voice session row', async () => {
      const result = await owner.query<{ id: string; branch_id: string }>(
        `SELECT id::text AS id, branch_id::text AS branch_id
         FROM voice_sessions WHERE guest_session_id = $1 ORDER BY started_at DESC LIMIT 1`,
        [guestSessionId],
      );
      return result.rows[0] ?? null;
    });
    expect(sessionRow.branch_id).toBe('00000000-0000-4000-8000-000000000011');

    await waitFor('voice turns', async () => {
      const result = await owner.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM voice_turns WHERE session_id = $1',
        [sessionRow.id],
      );
      return Number(result.rows[0]?.count) >= 2 ? true : null;
    });

    await waitFor('voice.session_started outbox', async () => {
      const result = await owner.query<{ id: string }>(
        `SELECT id::text FROM outbox_events WHERE event_type = 'voice.session_started'
         AND aggregate_id = $1 LIMIT 1`,
        [sessionRow.id],
      );
      return result.rows[0] ?? null;
    });

    await waitFor('voice.cart_first_item outbox', async () => {
      const result = await owner.query<{ id: string }>(
        `SELECT id::text FROM outbox_events WHERE event_type = 'voice.cart_first_item'
         AND aggregate_id = $1 LIMIT 1`,
        [sessionRow.id],
      );
      return result.rows[0] ?? null;
    });

    // Live 86: the menu subscriber pushes the sold-out frame to this session.
    await owner.query(
      `INSERT INTO outbox_events (branch_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, 'menu_item', $2, 'item.sold_out', $3::jsonb)`,
      [
        '00000000-0000-4000-8000-000000000011',
        soldOutItemId,
        JSON.stringify({
          menu_item_id: soldOutItemId,
          name: 'Beef Biryani',
          suggestions: [],
        }),
      ],
    );
    const soldOut = await waitFrame(
      'menu.item_sold_out',
      (frame) => frame.menu_item_id === soldOutItemId,
    );
    expect(soldOut.name).toBe('Beef Biryani');

    socket.send(JSON.stringify({ type: 'text.input', text: 'checkout please' }));
    const order = await waitFor('voice order', async () => {
      const result = await owner.query<{ id: string; channel: string }>(
        `SELECT id::text AS id, channel FROM orders
         WHERE guest_session_id = $1 AND channel = 'voice'
         ORDER BY created_at DESC LIMIT 1`,
        [guestSessionId],
      );
      return result.rows[0] ?? null;
    });
    expect(order.channel).toBe('voice');

    await waitFor('voice.checkout_intended outbox', async () => {
      const result = await owner.query<{ id: string }>(
        `SELECT id::text FROM outbox_events WHERE event_type = 'voice.checkout_intended'
         AND aggregate_id = $1 LIMIT 1`,
        [sessionRow.id],
      );
      return result.rows[0] ?? null;
    });

    socket.send(JSON.stringify({ type: 'session.close' }));
    await waitFor('session finalized', async () => {
      const result = await owner.query<{ ended_at: Date | null; outcome: string | null }>(
        'SELECT ended_at, outcome FROM voice_sessions WHERE id = $1',
        [sessionRow.id],
      );
      const row = result.rows[0];
      return row?.ended_at ? row : null;
    });

    const finalized = await owner.query<{ outcome: string }>(
      'SELECT outcome FROM voice_sessions WHERE id = $1',
      [sessionRow.id],
    );
    expect(finalized.rows[0]?.outcome).toBe('converted');

    await waitFor('voice.session_ended outbox', async () => {
      const result = await owner.query<{ id: string }>(
        `SELECT id::text FROM outbox_events WHERE event_type = 'voice.session_ended'
         AND aggregate_id = $1 LIMIT 1`,
        [sessionRow.id],
      );
      return result.rows[0] ?? null;
    });
  }, 120_000);
});
