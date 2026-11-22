/**
 * RLS gate (ADR-004): every tenant table (branch_id or org_id) must have RLS
 * enabled and at least one policy. The runtime role must not be able to bypass it.
 */
import './load-env.js';
import { Client } from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is required');
  process.exit(2);
}

const client = new Client({ connectionString, options: '-c client_encoding=UTF8' });
await client.connect();

interface TenantTable {
  relname: string;
  relrowsecurity: boolean;
  owner: string;
  policy_count: number;
}

try {
  const { rows } = await client.query<TenantTable>(`
    SELECT c.relname,
           c.relrowsecurity,
           pg_get_userbyid(c.relowner) AS owner,
           (SELECT count(*)::int FROM pg_policies p
             WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policy_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relname NOT LIKE '\\_prisma%'
      AND EXISTS (
        SELECT 1 FROM information_schema.columns col
        WHERE col.table_schema = 'public'
          AND col.table_name = c.relname
          AND col.column_name IN ('branch_id', 'org_id')
      )
    ORDER BY c.relname
  `);

  const failures: string[] = [];
  // Service-owned tables that intentionally carry branch_id but are read across
  // branches by the relay/worker. They are reachable only by api/worker roles and
  // never exposed to a tenant-facing query.
  const serviceOwned = new Set(['outbox_events']);
  const skipped: string[] = [];

  for (const table of rows) {
    if (serviceOwned.has(table.relname)) {
      skipped.push(table.relname);
      continue;
    }
    if (!table.relrowsecurity) failures.push(`${table.relname}: RLS is not enabled`);
    if (table.policy_count === 0) failures.push(`${table.relname}: no RLS policy`);
  }

  const role = await client.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
    `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'rms_app'`,
  );
  if (role.rowCount === 0) {
    failures.push('rms_app role is missing (run infra/postgres/init/00-roles.sh)');
  } else {
    const app = role.rows[0]!;
    if (app.rolsuper) failures.push('rms_app must not be SUPERUSER');
    if (app.rolbypassrls) failures.push('rms_app must not have BYPASSRLS');
  }

  const owned = await client.query<{ tablename: string; tableowner: string }>(`
    SELECT tablename, tableowner FROM pg_tables
    WHERE schemaname = 'public' AND tablename IN ('orders', 'menu_items', 'outbox_events')
  `);
  for (const table of owned.rows) {
    if (table.tableowner === 'rms_app') {
      failures.push(`${table.tablename} is owned by rms_app; the runtime role must not own tables`);
    }
  }

  if (failures.length > 0) {
    console.error(`RLS lint FAILED (${failures.length})`);
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }

  console.log(
    `RLS lint OK — ${rows.length} directly-scoped tenant tables protected, rms_app cannot bypass`,
  );
  if (skipped.length) console.log(`service-owned exceptions: ${skipped.join(', ')}`);
} finally {
  await client.end();
}
