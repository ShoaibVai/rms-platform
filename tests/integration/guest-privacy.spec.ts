import 'dotenv/config';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guestDataExportSchema } from '../../packages/shared-types/src/index.js';

/**
 * docs/security §5 / docs/contracts §3.1: GDPR export and erasure.
 *
 * A throw-away guest with an order (notes + allergy callout), loyalty ledger,
 * reservation and voice transcript is inserted as the owner role, then exercised
 * through the Hono API so RLS and the audit trail are real.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = path.join(ROOT, 'services/api');
const PORT = 3124;
const BASE = `http://127.0.0.1:${PORT}`;

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

const ORG = '00000000-0000-4000-8000-000000000001';
const BRANCH = '00000000-0000-4000-8000-000000000011';
const TABLE = '00000000-0000-4000-8000-000000000401';

const GUEST = randomUUID();
const SESSION = randomUUID();
const ORDER = randomUUID();
const LINE = randomUUID();
const VOICE = randomUUID();
const RESERVATION = randomUUID();

const PII = {
  email: `erase-me-${randomUUID()}@example.com`,
  phone: `+88017${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
  name: 'Erase Me',
  notes: 'VIP prefers the window seat',
};

async function api<T = Record<string, unknown>>(
  route: string,
  options: { token?: string; method?: string; body?: unknown } = {},
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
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
  return { status: response.status, body: body as T };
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

describe.skipIf(!enabled)('guest GDPR export and erasure', () => {
  let child: ChildProcess;
  let owner: Client;
  let manager: string;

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
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    await waitForHealth();

    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    const login = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'manager@demo.rms', password: 'demo1234!' },
    });
    expect(login.status).toBe(200);
    manager = login.body.access_token;

    const menu = await owner.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    const menuItemId = menu.rows[0]?.id;
    if (!menuItemId) throw new Error('seed has no menu items');

    await owner.query(
      `INSERT INTO guests (id, org_id, email, phone, full_name, segment, total_visits,
                           total_spend, notes, consent_contact)
       VALUES ($1, $2, $3, $4, $5, 'vip', 3, '2500.00', $6, true)`,
      [GUEST, ORG, PII.email, PII.phone, PII.name, PII.notes],
    );
    await owner.query(
      `INSERT INTO guest_sessions (id, branch_id, table_id, token, locale, status)
       VALUES ($1, $2, $3, $4, 'en', 'closed')`,
      [SESSION, BRANCH, TABLE, `gdpr-${randomBytes(8).toString('hex')}`],
    );
    await owner.query(
      `INSERT INTO orders (id, branch_id, table_id, guest_session_id, guest_id, order_no,
                           channel, status, subtotal, tax_amount, service_charge, total,
                           currency, allergy_flags)
       VALUES ($1, $2, $3, $4, $5, $6, 'qr', 'closed', '1040.00', '52.00', '104.00',
               '1196.00', 'BDT', $7)`,
      [ORDER, BRANCH, TABLE, SESSION, GUEST, `GDPR-${randomUUID().slice(0, 8)}`, ['peanuts']],
    );
    await owner.query(
      `INSERT INTO order_items (id, order_id, menu_item_id, line_no, name_snapshot,
                                unit_price_snapshot, qty, status, station, notes,
                                allergy_callout, allergen_snapshot)
       VALUES ($1, $2, $3, 1, 'Mutton Biryani', '520.00', 2, 'served', 'grill', $4, $5, $6)`,
      [LINE, ORDER, menuItemId, 'no onion — for Erase Me', 'PEANUT ALLERGY — GUEST 1', ['peanuts']],
    );
    await owner.query(
      `INSERT INTO loyalty_accounts (org_id, guest_id, points, tier) VALUES ($1, $2, 120, 'silver')`,
      [ORG, GUEST],
    );
    await owner.query(
      `INSERT INTO loyalty_transactions (org_id, account_id, delta, reason)
       VALUES ($1, $2, 120, 'signup bonus')`,
      [ORG, GUEST],
    );
    await owner.query(
      `INSERT INTO reservations (id, branch_id, guest_id, party_size, slot, status, source)
       VALUES ($1, $2, $3, 4, '2027-06-01T19:00:00Z', 'confirmed', 'phone')`,
      [RESERVATION, BRANCH, GUEST],
    );
    await owner.query(
      `INSERT INTO voice_sessions (id, branch_id, table_id, guest_session_id, locale,
                                   outcome, turn_count)
       VALUES ($1, $2, $3, $4, 'en', 'converted', 1)`,
      [VOICE, BRANCH, TABLE, SESSION],
    );
    await owner.query(
      `INSERT INTO voice_turns (session_id, turn_idx, role, text)
       VALUES ($1, 0, 'guest', 'I would like a mutton biryani for Erase Me')`,
      [VOICE],
    );
  }, 90_000);

  afterAll(async () => {
    if (owner) {
      await owner.query('DELETE FROM voice_sessions WHERE id = $1', [VOICE]).catch(() => undefined);
      await owner.query('DELETE FROM orders WHERE id = $1', [ORDER]).catch(() => undefined);
      await owner
        .query('DELETE FROM reservations WHERE id = $1', [RESERVATION])
        .catch(() => undefined);
      await owner
        .query('DELETE FROM loyalty_accounts WHERE guest_id = $1', [GUEST])
        .catch(() => undefined);
      await owner
        .query('DELETE FROM guest_sessions WHERE id = $1', [SESSION])
        .catch(() => undefined);
      await owner.query('DELETE FROM guests WHERE id = $1', [GUEST]).catch(() => undefined);
      await owner.end().catch(() => undefined);
    }
    if (child && !child.killed) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 3000))]);
    }
  });

  it('exports the full guest record and audits the access', async () => {
    const waiter = await api<{ access_token: string }>('/s/auth/login', {
      method: 'POST',
      body: { email: 'waiter@demo.rms', password: 'demo1234!' },
    });
    const denied = await api(`/a/guests/${GUEST}/export`, {
      method: 'POST',
      token: waiter.body.access_token,
    });
    expect(denied.status).toBe(403);

    const result = await api<Record<string, unknown>>(`/a/guests/${GUEST}/export`, {
      method: 'POST',
      token: manager,
    });
    expect(result.status).toBe(200);

    const parsed = guestDataExportSchema.safeParse(result.body);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error?.issues)).toBe(true);

    const body = result.body as {
      guest: { email: string; org_id: string };
      orders: Array<{ id: string; items: Array<{ notes: string }> }>;
      reservations: Array<{ id: string }>;
      loyalty: { account: { points: number }; transactions: unknown[] };
      voice_sessions: Array<{ turns: Array<{ text: string }> }>;
    };
    expect(body.guest.email).toBe(PII.email);
    expect(body.guest.org_id).toBe(ORG);
    expect(body.orders.map((order) => order.id)).toEqual([ORDER]);
    expect(body.orders[0]?.items[0]?.notes).toContain('Erase Me');
    expect(body.reservations.map((row) => row.id)).toEqual([RESERVATION]);
    expect(body.loyalty.account.points).toBe(120);
    expect(body.loyalty.transactions).toHaveLength(1);
    expect(body.voice_sessions[0]?.turns[0]?.text).toContain('biryani');

    const audit = await owner.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY id`,
      [GUEST],
    );
    expect(audit.rows.map((row) => row.action)).toContain('guest.exported');
  });

  it('erases PII, purges transcripts and keeps anonymized orders', async () => {
    const result = await api<{
      guest_id: string;
      deleted_at: string;
      anonymized_orders: number;
      purged_transcripts: number;
    }>(`/a/guests/${GUEST}/delete`, { method: 'POST', token: manager });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      guest_id: GUEST,
      anonymized_orders: 1,
      purged_transcripts: 1,
    });

    const guest = await owner.query<{
      email: string | null;
      phone: string | null;
      full_name: string | null;
      notes: string | null;
      consent_contact: boolean;
      deleted_at: Date | null;
    }>(
      `SELECT email, phone, full_name, notes, consent_contact, deleted_at
       FROM guests WHERE id = $1`,
      [GUEST],
    );
    expect(guest.rows[0]).toMatchObject({
      email: null,
      phone: null,
      full_name: null,
      notes: null,
      consent_contact: false,
    });
    expect(guest.rows[0]?.deleted_at).toBeInstanceOf(Date);

    const order = await owner.query<{
      allergy_flags: string[];
      total: string;
    }>(`SELECT allergy_flags, total FROM orders WHERE id = $1`, [ORDER]);
    expect(order.rows).toHaveLength(1);
    expect(order.rows[0]?.allergy_flags).toEqual([]);
    expect(order.rows[0]?.total).toBe('1196.00');

    const line = await owner.query<{
      notes: string | null;
      allergy_callout: string | null;
      allergen_snapshot: string[];
    }>(`SELECT notes, allergy_callout, allergen_snapshot FROM order_items WHERE id = $1`, [LINE]);
    expect(line.rows[0]).toMatchObject({
      notes: null,
      allergy_callout: null,
      allergen_snapshot: [],
    });

    const turns = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM voice_turns WHERE session_id = $1`,
      [VOICE],
    );
    expect(turns.rows[0]?.count).toBe('0');
    const voice = await owner.query<{ guest_session_id: string | null }>(
      `SELECT guest_session_id FROM voice_sessions WHERE id = $1`,
      [VOICE],
    );
    expect(voice.rows[0]?.guest_session_id).toBeNull();

    const loyalty = await owner.query<{ points: number }>(
      `SELECT points FROM loyalty_accounts WHERE guest_id = $1`,
      [GUEST],
    );
    expect(loyalty.rows[0]?.points).toBe(0);

    const audit = await owner.query<{ action: string; before: unknown; after: unknown }>(
      `SELECT action, before, after FROM audit_logs WHERE entity_id = $1 ORDER BY id`,
      [GUEST],
    );
    expect(audit.rows.map((row) => row.action)).toContain('guest.deleted');
    const deleted = audit.rows.find((row) => row.action === 'guest.deleted');
    const auditText = JSON.stringify(deleted);
    expect(auditText).not.toContain(PII.email);
    expect(auditText).not.toContain(PII.phone);
    expect(auditText).not.toContain(PII.name);
    expect(deleted?.after).toMatchObject({ anonymized_orders: 1, purged_transcripts: 1 });
  });

  it('hides a deleted guest from reads and blocks a second erasure', async () => {
    const detail = await api(`/a/guests/${GUEST}`, { token: manager });
    expect(detail.status).toBe(404);

    const list = await api<{ data: Array<{ id: string }> }>('/a/guests?limit=100', {
      token: manager,
    });
    expect(list.status).toBe(200);
    expect(list.body.data.map((row) => row.id)).not.toContain(GUEST);

    const again = await api(`/a/guests/${GUEST}/delete`, { method: 'POST', token: manager });
    expect(again.status).toBe(404);

    const exportAfter = await api(`/a/guests/${GUEST}/export`, {
      method: 'POST',
      token: manager,
    });
    expect(exportAfter.status).toBe(404);
  });
});
