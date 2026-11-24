/**
 * Schema drift gate: generate into a throwaway directory and fail if the
 * TypeScript schema produces SQL that is not represented in `drizzle/`.
 */
import './load-env.js';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const drizzleBin = fileURLToPath(new URL('../node_modules/drizzle-kit/bin.cjs', import.meta.url));
const outRel = '.tmp/drizzle-drift';
const out = join(packageRoot, outRel);
const migrationsDir = join(packageRoot, 'drizzle');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(migrationsDir, out, { recursive: true });

function sqlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...sqlFiles(full));
    else if (entry.endsWith('.sql')) files.push(full);
  }
  return files;
}

try {
  const before = new Set(sqlFiles(out));
  const result = spawnSync(process.execPath, [drizzleBin, 'generate', '--name', 'drift_check'], {
    cwd: packageRoot,
    encoding: 'utf8',
    env: { ...process.env, DRIZZLE_OUT: outRel },
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if ((result.status ?? 1) !== 0 || /error/i.test(result.stderr ?? '')) {
    process.exit(result.status && result.status !== 0 ? result.status : 1);
  }

  const generated = sqlFiles(out).filter((file) => !before.has(file));
  if (generated.length > 0) {
    console.error('Schema drift detected: run `pnpm db:generate` and commit the migration.');
    for (const file of generated) console.error(`- ${file}`);
    process.exit(1);
  }
  console.log('schema drift OK — no ungenerated changes');
} finally {
  rmSync(out, { recursive: true, force: true });
}
