/**
 * Run Prisma migrate with the owner/migrator URL.
 * The runtime DATABASE_URL is rms_app (non-owner) and cannot run DDL, so the
 * migrate/seed commands prefer MIGRATE_DATABASE_URL.
 */
import './load-env.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('MIGRATE_DATABASE_URL (or DATABASE_URL) is required');
  process.exit(2);
}

const reset = process.argv.includes('--reset');
const prismaCli = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url));
const args = reset ? ['migrate', 'reset', '--force', '--skip-seed'] : ['migrate', 'deploy'];

const result = spawnSync(process.execPath, [prismaCli, ...args], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url },
});

if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);

if (reset) {
  const { runSeed } = await import('./seed.js');
  await runSeed();
}
