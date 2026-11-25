import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import {
  closeDatabase,
  createDatabase,
  orders,
  organizations,
  withTenant,
} from '../../packages/db/src/drizzle.js';
import type { DatabaseClient } from '../../packages/db/src/drizzle.js';

/**
 * Proves the ADR-004 claim: a forged/incorrect branch context cannot read or
 * write another branch's rows, even with a valid connection. Runs as rms_app
 * (non-owner, no BYPASSRLS); setup/teardown use the owner connection.
 *
 * Requires a migrated database and:
 *   MIGRATE_DATABASE_URL (or DATABASE_URL)  owner/migrator URL
 *   DATABASE_URL_APP                        rms_app URL
 */
const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const appUrl = process.env.DATABASE_URL_APP;
const enabled = Boolean(ownerUrl && appUrl);

const orgA = randomUUID();
const orgB = randomUUID();
const branchA = randomUUID();
const branchB = randomUUID();
const orderA = randomUUID();
const orderB = randomUUID();

describe.skipIf(!enabled)('RLS branch isolation (ADR-004)', () => {
  let owner: Client;
  let app: Client;
  let db: DatabaseClient;

  beforeAll(async () => {
    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1, 'Org A', $2), ($3, 'Org B', $4)`,
      [orgA, `org-a-${orgA.slice(0, 8)}`, orgB, `org-b-${orgB.slice(0, 8)}`],
    );
    await owner.query(
      `INSERT INTO branches (id, org_id, code, name) VALUES
         ($1, $2, $3, 'Branch A'), ($4, $5, $6, 'Branch B')`,
      [branchA, orgA, `a-${branchA.slice(0, 8)}`, branchB, orgB, `b-${branchB.slice(0, 8)}`],
    );
    await owner.query(
      `INSERT INTO orders (id, branch_id, order_no, channel, status)
       VALUES ($1, $2, 'A-0001', 'qr', 'placed'), ($3, $4, 'B-0001', 'qr', 'placed')`,
      [orderA, branchA, orderB, branchB],
    );

    app = new Client({ connectionString: appUrl });
    await app.connect();

    db = createDatabase({ connectionString: appUrl, max: 2, applicationName: 'rms-rls-test' });
  });

  afterAll(async () => {
    if (owner) {
      await owner.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [[orderA, orderB]]);
      await owner.query(`DELETE FROM branches WHERE id = ANY($1::uuid[])`, [[branchA, branchB]]);
      await owner.query(`DELETE FROM organizations WHERE id = ANY($1::uuid[])`, [[orgA, orgB]]);
      await owner.end();
    }
    if (db) await closeDatabase(db);
    if (app) await app.end();
  });

  async function withScope<T>(
    context: { orgId: string; branchIds: string[] } | null,
    fn: () => Promise<T>,
  ): Promise<T> {
    await app.query('BEGIN');
    try {
      if (context) {
        await app.query(`SELECT set_config('rms.org_id', $1, true)`, [context.orgId]);
        await app.query(`SELECT set_config('rms.branch_ids', $1, true)`, [
          context.branchIds.join(','),
        ]);
      }
      const result = await fn();
      await app.query('COMMIT');
      return result;
    } catch (error) {
      await app.query('ROLLBACK');
      throw error;
    }
  }

  it('shows only the rows of the active branch', async () => {
    const rows = await withScope({ orgId: orgA, branchIds: [branchA] }, async () => {
      const result = await app.query<{ id: string }>(`SELECT id FROM orders ORDER BY id`);
      return result.rows.map((row) => row.id);
    });

    expect(rows).toEqual([orderA]);
  });

  it('switching the branch context switches the visible rows', async () => {
    const rows = await withScope({ orgId: orgB, branchIds: [branchB] }, async () => {
      const result = await app.query<{ id: string }>(`SELECT id FROM orders ORDER BY id`);
      return result.rows.map((row) => row.id);
    });

    expect(rows).toEqual([orderB]);
  });

  it('returns nothing when no tenant context is set (deny by default)', async () => {
    const rows = await withScope(null, async () => {
      const result = await app.query<{ id: string }>(`SELECT id FROM orders`);
      return result.rows;
    });

    expect(rows).toEqual([]);
  });

  it('rejects an insert into another branch (WITH CHECK)', async () => {
    await expect(
      withScope({ orgId: orgA, branchIds: [branchA] }, async () => {
        await app.query(
          `INSERT INTO orders (branch_id, order_no, channel, status)
           VALUES ($1, 'B-9999', 'qr', 'placed')`,
          [branchB],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('applies the same isolation through Drizzle withTenant()', async () => {
    const rows = await withTenant(db, { orgId: orgA, branchIds: [branchA] }, (tx) =>
      tx.select({ id: orders.id }).from(orders),
    );
    expect(rows.map((row) => row.id)).toEqual([orderA]);

    const foreign = await withTenant(db, { orgId: orgB, branchIds: [branchB] }, (tx) =>
      tx.select({ id: orders.id }).from(orders),
    );
    expect(foreign.map((row) => row.id)).toEqual([orderB]);
  });

  it('allows an org-scoped transaction with no branches (fail-closed for branch tables)', async () => {
    const orgRows = await withTenant(db, { orgId: orgA, branchIds: [] }, (tx) =>
      tx.select({ id: organizations.id }).from(organizations),
    );
    expect(orgRows.map((row) => row.id)).toEqual([orgA]);

    const branchRows = await withTenant(db, { orgId: orgA, branchIds: [] }, (tx) =>
      tx.select({ id: orders.id }).from(orders),
    );
    expect(branchRows).toEqual([]);
  });
});
