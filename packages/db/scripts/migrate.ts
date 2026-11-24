/**
 * Apply Drizzle migrations as the owner/migrator role.
 *
 * `MIGRATE_DATABASE_URL` is preferred because the runtime `DATABASE_URL`
 * uses `rms_app` (non-owner, no DDL). `--reset` is development/test only.
 */
import './load-env.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('MIGRATE_DATABASE_URL (or DATABASE_URL) is required');
  process.exit(2);
}

const reset = process.argv.includes('--reset');
if (reset && process.env.NODE_ENV === 'production') {
  console.error('db:reset is refused in production');
  process.exit(2);
}

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const drizzleBin = fileURLToPath(new URL('../node_modules/drizzle-kit/bin.cjs', import.meta.url));

if (reset) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query('GRANT USAGE ON SCHEMA public TO PUBLIC');
  } finally {
    await client.end();
  }
}

const result = spawnSync(process.execPath, [drizzleBin, 'migrate'], {
  cwd: packageRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    MIGRATE_DATABASE_URL: url,
    DATABASE_URL: url,
  },
});

if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);

if (reset) {
  const { runSeed } = await import('./seed.js');
  await runSeed();
}
