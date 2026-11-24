import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';

/**
 * Two schema defects were fixed after the audit:
 *
 * - MGT-05: the reservation slot key ignored status and nullable table_id, so a
 *   cancelled reservation blocked re-booking forever.
 * - MGT-12/ADR-004: the loyalty ledger carried no org_id; tenancy was implied
 *   through a join and the account key ignored the org.
 *
 * Requires a migrated database (MIGRATE_DATABASE_URL or DATABASE_URL).
 */
const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

const org = randomUUID();
const branch = randomUUID();
const guest = randomUUID();
const table = randomUUID();

describe.skipIf(!enabled)('tenancy constraints (MGT-05, ADR-004)', () => {
  let owner: Client;

  beforeAll(async () => {
    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      org,
      'Constraint Fixtures',
      `constraint-${org.slice(0, 8)}`,
    ]);
    await owner.query(
      `INSERT INTO branches (id, org_id, code, name) VALUES ($1, $2, $3, 'Constraint Branch')`,
      [branch, org, `c-${branch.slice(0, 8)}`],
    );
    await owner.query(`INSERT INTO guests (id, org_id) VALUES ($1, $2)`, [guest, org]);
    await owner.query(
      `INSERT INTO restaurant_tables (id, branch_id, label, qr_token)
       VALUES ($1, $2, 'C1', $3)`,
      [table, branch, `qr-${table.slice(0, 12)}`],
    );
  });

  afterAll(async () => {
    if (owner) {
      await owner.query(`DELETE FROM reservations WHERE branch_id = $1`, [branch]);
      await owner.query(`DELETE FROM loyalty_transactions WHERE org_id = $1`, [org]);
      await owner.query(`DELETE FROM loyalty_accounts WHERE org_id = $1`, [org]);
      await owner.query(`DELETE FROM restaurant_tables WHERE id = $1`, [table]);
      await owner.query(`DELETE FROM guests WHERE id = $1`, [guest]);
      await owner.query(`DELETE FROM branches WHERE id = $1`, [branch]);
      await owner.query(`DELETE FROM organizations WHERE id = $1`, [org]);
      await owner.end();
    }
  });

  it('lets a cancelled reservation be re-booked for the same slot', async () => {
    const slot = '2026-12-01T19:00:00Z';
    await owner.query(
      `INSERT INTO reservations (branch_id, table_id, party_size, slot, status)
       VALUES ($1, $2, 2, $3, 'cancelled')`,
      [branch, table, slot],
    );
    await owner.query(
      `INSERT INTO reservations (branch_id, table_id, party_size, slot, status)
       VALUES ($1, $2, 2, $3, 'confirmed')`,
      [branch, table, slot],
    );

    const live = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM reservations
       WHERE branch_id = $1 AND table_id = $2 AND status IN ('pending','confirmed')`,
      [branch, table],
    );
    expect(live.rows[0]?.count).toBe('1');
  });

  it('still rejects two live reservations for the same table and slot', async () => {
    await expect(
      owner.query(
        `INSERT INTO reservations (branch_id, table_id, party_size, slot, status)
         VALUES ($1, $2, 2, '2026-12-01T19:00:00Z', 'pending')`,
        [branch, table],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('does not treat unassigned reservations as slot conflicts', async () => {
    const slot = '2026-12-02T19:00:00Z';
    await owner.query(
      `INSERT INTO reservations (branch_id, party_size, slot, status)
       VALUES ($1, 2, $2, 'pending'), ($1, 4, $2, 'pending')`,
      [branch, slot],
    );
  });

  it('keys loyalty accounts by (org_id, guest_id) and scopes the ledger by org', async () => {
    await owner.query(`INSERT INTO loyalty_accounts (org_id, guest_id) VALUES ($1, $2)`, [
      org,
      guest,
    ]);

    const pk = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'loyalty_accounts'::regclass AND contype = 'p'`,
    );
    expect(pk.rows[0]?.def).toBe('PRIMARY KEY (org_id, guest_id)');

    const ledger = await owner.query<{ is_nullable: string }>(
      `SELECT is_nullable FROM information_schema.columns
       WHERE table_name = 'loyalty_transactions' AND column_name = 'org_id'`,
    );
    expect(ledger.rows[0]?.is_nullable).toBe('NO');
  });
});
