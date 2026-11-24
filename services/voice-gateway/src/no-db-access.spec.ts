import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('./', import.meta.url));

function files(dir: string): string[] {
  const entries: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) entries.push(...files(full));
    else entries.push(full);
  }
  return entries;
}

/**
 * Phase 3 gate: the voice pipeline has no database access. A future import of
 * Prisma, Drizzle or `pg` in the gateway must fail this test, not just code
 * review (ADR-005/ADR-012).
 */
describe('voice-gateway has no database access', () => {
  it('does not import an ORM, pg or DATABASE_URL anywhere in src', () => {
    const offenders = files(root)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('no-db-access.spec.ts'))
      .filter((file) => {
        const content = readFileSync(file, 'utf8');
        return /@rms\/db|@prisma\/client|PrismaClient|drizzle-orm|from ['"]pg['"]|DATABASE_URL/.test(
          content,
        );
      });
    expect(offenders).toEqual([]);
  });

  it('does not declare database dependencies in package.json', () => {
    const pkg = JSON.parse(readFileSync(join(root, '..', 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    expect(names).not.toContain('@rms/db');
    expect(names).not.toContain('@prisma/client');
    expect(names).not.toContain('prisma');
    expect(names).not.toContain('drizzle-orm');
    expect(names).not.toContain('pg');
  });
});
