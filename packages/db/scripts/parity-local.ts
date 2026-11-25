/**
 * Run the schema-parity gate against disposable databases.
 *
 * CI provisions rms_sql/rms_drizzle itself; locally `pnpm db:parity` needs both
 * URLs, which made the documented Phase 1 gate impossible to run from `.env`.
 * This orchestrator creates `<db>_parity_sql` / `<db>_parity_drizzle`, applies
 * `docs/data/schema.sql` to one and the Drizzle migrations to the other, then
 * diffs them. The databases are left in place for inspection and dropped on the
 * next run.
 *
 * Requires the owner/migrator URL (MIGRATE_DATABASE_URL, or DATABASE_URL).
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
const sqlDb = `${baseDb}_parity_sql`;
const drizzleDb = `${baseDb}_parity_drizzle`;

const adminUrl = new URL(ownerUrl);
adminUrl.pathname = '/postgres';

function urlFor(database: string): string {
  const url = new URL(ownerUrl as string);
  url.pathname = `/${database}`;
  return url.toString();
}

function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  for (const database of [sqlDb, drizzleDb]) {
    await admin.query(`DROP DATABASE IF EXISTS ${identifier(database)}`);
    await admin.query(`CREATE DATABASE ${identifier(database)}`);
  }
} finally {
  await admin.end();
}

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

function run(script: string, args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)), script, ...args],
    {
      cwd: packageRoot,
      env: { ...process.env, ...env },
      stdio: 'inherit',
    },
  );
  if ((result.status ?? 1) !== 0) {
    console.error(`parity step failed: ${script}`);
    process.exit(result.status ?? 1);
  }
}

console.log(`parity databases ready: ${sqlDb}, ${drizzleDb}`);

run('scripts/apply-sql.ts', ['../../docs/data/schema.sql'], { DATABASE_URL: urlFor(sqlDb) });
run('scripts/migrate.ts', [], {
  MIGRATE_DATABASE_URL: urlFor(drizzleDb),
  DATABASE_URL: urlFor(drizzleDb),
});
run('scripts/parity.ts', [], {
  PARITY_SQL_URL: urlFor(sqlDb),
  PARITY_DRIZZLE_URL: urlFor(drizzleDb),
});
