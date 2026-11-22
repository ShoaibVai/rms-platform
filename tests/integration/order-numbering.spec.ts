import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';

/**
 * ADR-008: order numbers are a per-branch *daily* sequence. This is the
 * regression the previous schema could not survive - the second business day
 * re-issued the same `order_no` and the unique index rejected the order.
 *
 * Requires a migrated database (MIGRATE_DATABASE_URL or DATABASE_URL).
 */
const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
const enabled = Boolean(ownerUrl);

const org = randomUUID();
const branch = randomUUID();
const yesterdayOrder = randomUUID();
const todayOrder = randomUUID();

describe.skipIf(!enabled)('daily order numbering (ADR-008)', () => {
  let owner: Client;

  beforeAll(async () => {
    owner = new Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      org,
      'Order Numbering',
      `order-no-${org.slice(0, 8)}`,
    ]);
    await owner.query(
      `INSERT INTO branches (id, org_id, code, name) VALUES ($1, $2, $3, 'Numbering Branch')`,
      [branch, org, `n-${branch.slice(0, 8)}`],
    );
  });

  afterAll(async () => {
    if (owner) {
      await owner.query(`DELETE FROM orders WHERE branch_id = $1`, [branch]);
      await owner.query(`DELETE FROM branches WHERE id = $1`, [branch]);
      await owner.query(`DELETE FROM organizations WHERE id = $1`, [org]);
      await owner.end();
    }
  });

  it('reuses the same order_no on a different business date', async () => {
    await owner.query(
      `INSERT INTO orders (id, branch_id, order_no, business_date, channel, status)
       VALUES ($1, $2, 'T01-0001', CURRENT_DATE - 1, 'qr', 'placed')`,
      [yesterdayOrder, branch],
    );
    await owner.query(
      `INSERT INTO orders (id, branch_id, order_no, business_date, channel, status)
       VALUES ($1, $2, 'T01-0001', CURRENT_DATE, 'qr', 'placed')`,
      [todayOrder, branch],
    );

    const rows = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM orders WHERE branch_id = $1 AND order_no = 'T01-0001'`,
      [branch],
    );
    expect(rows.rows[0]?.count).toBe('2');
  });

  it('still rejects a duplicate order_no on the same business date', async () => {
    await expect(
      owner.query(
        `INSERT INTO orders (branch_id, order_no, business_date, channel, status)
         VALUES ($1, 'T01-0001', CURRENT_DATE, 'qr', 'placed')`,
        [branch],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('replaced the day-blind unique index with the business-day key', async () => {
    const indexes = await owner.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'orders'
         AND indexname IN ('idx_orders_no_daily', 'idx_orders_business_day')`,
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual(['idx_orders_business_day']);
  });
});
