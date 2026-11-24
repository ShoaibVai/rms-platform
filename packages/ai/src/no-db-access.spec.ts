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

describe('@rms/ai is database-free', () => {
  it('never imports an ORM, pg or DATABASE_URL', () => {
    const offenders = files(root)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('no-db-access.spec.ts'))
      .filter((file) => {
        const content = readFileSync(file, 'utf8');
        return /@rms\/db|@prisma\/client|drizzle-orm|from ['"]pg['"]|DATABASE_URL/.test(content);
      });
    expect(offenders).toEqual([]);
  });
});
