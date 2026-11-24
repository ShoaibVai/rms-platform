import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * ADR-007 / docs/security §1: provider webhooks are signature-verified over the
 * exact request bytes, are idempotent per provider event id, and never rely on
 * a body parser that could re-encode the payload.
 *
 * This posts through the same Hono handler that nginx proxies to, with a body
 * containing multi-byte characters and CRLF whitespace to catch any decode +
 * re-encode in the request path.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3123;
const BASE = `http://127.0.0.1:${PORT}`;

const STRIPE_SECRET = 'whsec_test_rms_webhook';
const RAZORPAY_SECRET = 'rzp_test_rms_webhook';

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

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

async function post(
  route: string,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(BASE + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

function stripeSignature(body: string, timestamp: number, secret = STRIPE_SECRET): string {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

describe.skipIf(!enabled)('payment webhooks: signed raw bodies', () => {
  let child: ChildProcess;
  let owner: Client;

  beforeAll(async () => {
    child = spawn(process.execPath, ['dist/hono/main.js'], {
      cwd: API_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_PORT: String(PORT),
        OUTBOX_RELAY_IN_API: 'false',
        HONO_SOCKET_EMITTER: 'false',
        STRIPE_WEBHOOK_SECRET: STRIPE_SECRET,
        RAZORPAY_WEBHOOK_SECRET: RAZORPAY_SECRET,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    await waitForHealth();

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();
  }, 60_000);

  afterAll(async () => {
    await owner?.end().catch(() => undefined);
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3000))]);
    }
  });

  it('accepts a signed Stripe event whose body must not be re-encoded', async () => {
    const eventId = `evt_probe_${randomUUID()}`;
    const timestamp = Math.floor(Date.now() / 1000);
    // Multi-byte text + CRLF: any decode/re-encode changes these bytes.
    const body = [
      '{',
      '  "id": "' + eventId + '",',
      '  "type": "payment_intent.created",',
      '  "data": { "object": { "id": "pi_probe", "description": "naïve — ১১২", "amount": 1000 } }',
      '}',
      '',
    ].join('\r\n');

    const accepted = await post('/webhooks/payments/stripe', body, {
      'stripe-signature': stripeSignature(body, timestamp),
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ received: true, duplicate: false });

    const replay = await post('/webhooks/payments/stripe', body, {
      'stripe-signature': stripeSignature(body, timestamp),
    });
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ received: true, duplicate: true });

    const inbox = await owner.query<{ status: string }>(
      `SELECT status FROM webhook_events WHERE provider = 'stripe' AND event_id = $1`,
      [eventId],
    );
    expect(inbox.rows).toEqual([{ status: 'processed' }]);
  });

  it('rejects a spoofed Stripe signature and a tampered body', async () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      id: `evt_spoof_${randomUUID()}`,
      type: 'payment_intent.created',
      data: { object: { id: 'pi_spoof' } },
    });
    const header = stripeSignature(body, timestamp);
    const flipped = header.endsWith('0') ? `${header.slice(0, -1)}1` : `${header.slice(0, -1)}0`;

    const spoofed = await post('/webhooks/payments/stripe', body, { 'stripe-signature': flipped });
    expect(spoofed.status).toBe(400);
    expect(spoofed.body).toMatchObject({
      status: 400,
      detail: 'Stripe signature verification failed',
    });

    const missing = await post('/webhooks/payments/stripe', body, {});
    expect(missing.status).toBe(400);

    // Same header, different bytes: the HMAC is over the body, not just the id.
    const tampered = await post(
      '/webhooks/payments/stripe',
      `{"id":"other","type":"x","data":{}}`,
      {
        'stripe-signature': header,
      },
    );
    expect(tampered.status).toBe(400);
  });

  it('accepts an idempotent Razorpay event and rejects a spoofed signature', async () => {
    const eventId = `evt_rzp_${randomUUID()}`;
    const body = JSON.stringify({
      event: 'payment.authorized',
      payload: { event_id: eventId, payment: { entity: { id: 'pay_probe' } } },
    });
    const signature = createHmac('sha256', RAZORPAY_SECRET).update(body).digest('hex');

    const accepted = await post('/webhooks/payments/razorpay', body, {
      'x-razorpay-signature': signature,
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ received: true, duplicate: false });

    const replay = await post('/webhooks/payments/razorpay', body, {
      'x-razorpay-signature': signature,
    });
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ received: true, duplicate: true });

    const spoofed = await post('/webhooks/payments/razorpay', body, {
      'x-razorpay-signature': 'f'.repeat(64),
    });
    expect(spoofed.status).toBe(400);
    expect(spoofed.body).toMatchObject({
      status: 400,
      detail: 'Razorpay signature verification failed',
    });
  });
});
