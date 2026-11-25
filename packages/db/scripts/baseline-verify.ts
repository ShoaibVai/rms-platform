/**
 * Baseline smoke gate: apply all Drizzle migrations to a disposable database
 * and assert the schema functions/RLS exist. This is the safe replacement for
 * "schema.sql vs Drizzle" parity during the cutover.
 */
import './load-env.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const ownerUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!ownerUrl) {
  console.error('MIGRATE_DATABASE_URL (or DATABASE_URL) is required');
  process.exit(2);
}

const base = new URL(ownerUrl);
const baseDb = decodeURIComponent(base.pathname.replace(/^\//, ''));
const checkDb = `${baseDb}_drizzle_check`;

const adminUrl = new URL(ownerUrl);
adminUrl.pathname = '/postgres';
const checkUrl = new URL(ownerUrl);
checkUrl.pathname = `/${checkDb}`;

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const drizzleBin = fileURLToPath(new URL('../node_modules/drizzle-kit/bin.cjs', import.meta.url));

function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  await admin.query(`DROP DATABASE IF EXISTS ${identifier(checkDb)}`);
  await admin.query(`CREATE DATABASE ${identifier(checkDb)}`);
} finally {
  await admin.end();
}

const migrate = spawnSync(process.execPath, [drizzleBin, 'migrate'], {
  cwd: packageRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    MIGRATE_DATABASE_URL: checkUrl.toString(),
    DATABASE_URL: checkUrl.toString(),
  },
});
if ((migrate.status ?? 1) !== 0) process.exit(migrate.status ?? 1);

const client = new Client({ connectionString: checkUrl.toString() });
await client.connect();
try {
  const tables = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM pg_tables WHERE schemaname = 'public'`,
  );
  const tableCount = Number(tables.rows[0]?.count ?? 0);
  if (tableCount < 53) {
    console.error(`baseline FAILED: expected >= 53 public tables, found ${tableCount}`);
    process.exit(1);
  }

  const functions = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('rms_uuid_v7','rms_current_org_id','rms_current_branch_ids',
                         'guest_menu','rms_branch_scope','rms_voice_session_lookup')`,
  );
  if (Number(functions.rows[0]?.count ?? 0) < 6) {
    console.error('baseline FAILED: required security-definer/helper functions are missing');
    process.exit(1);
  }

  const unprotected = await client.query<{ relname: string }>(`
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND EXISTS (
        SELECT 1 FROM information_schema.columns col
        WHERE col.table_schema = 'public' AND col.table_name = c.relname
          AND col.column_name IN ('branch_id','org_id')
      )
      AND c.relname <> 'outbox_events'
      AND c.relrowsecurity = false
  `);
  if (unprotected.rowCount && unprotected.rowCount > 0) {
    console.error(
      'baseline FAILED: tenant tables without RLS:',
      unprotected.rows.map((r) => r.relname),
    );
    process.exit(1);
  }

  const migrations = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
  );
  if (Number(migrations.rows[0]?.count ?? 0) < 4) {
    console.error('baseline FAILED: expected at least 4 applied migrations');
    process.exit(1);
  }

  console.log(
    `baseline OK — ${tableCount} tables, ${functions.rows[0]?.count} functions, ` +
      `${migrations.rows[0]?.count} migrations`,
  );
} finally {
  await client.end();
  const cleanup = new Client({ connectionString: adminUrl.toString() });
  await cleanup.connect();
  await cleanup.query(`DROP DATABASE IF EXISTS ${identifier(checkDb)} WITH (FORCE)`);
  await cleanup.end();
}
