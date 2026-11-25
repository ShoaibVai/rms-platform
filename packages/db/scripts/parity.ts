/**
 * Schema parity: docs/data/schema.sql (generated reference) vs Drizzle migrations.
 * The two databases must expose the same public tables, columns, constraints
 * and indexes. Run against two throwaway databases:
 *
 *   PARITY_SQL_URL=... PARITY_DRIZZLE_URL=... pnpm db:parity
 */
import './load-env.js';
import { Client } from 'pg';

interface Diff {
  kind: string;
  key: string;
  sql: string;
  drizzle: string;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is required`);
    process.exit(2);
  }
  return value;
}

const sqlUrl = requireEnv('PARITY_SQL_URL');
const drizzleUrl = requireEnv('PARITY_DRIZZLE_URL');

async function collect(url: string) {
  const client = new Client({ connectionString: url, options: '-c client_encoding=UTF8' });
  await client.connect();
  try {
    const columns = await client.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      udt_name: string;
      is_nullable: string;
      column_default: string | null;
      character_maximum_length: number | null;
      numeric_precision: number | null;
      numeric_scale: number | null;
    }>(`
      SELECT table_name, column_name, data_type, udt_name, is_nullable,
             column_default, character_maximum_length, numeric_precision, numeric_scale
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name NOT LIKE '\\_prisma%'
      ORDER BY table_name, ordinal_position
    `);

    const constraints = await client.query<{ table_name: string; conname: string; def: string }>(`
      SELECT conrelid::regclass::text AS table_name, conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace
        AND conrelid::regclass::text NOT LIKE '\\_prisma%'
      ORDER BY 1, 2
    `);

    const indexes = await client.query<{ tablename: string; indexname: string; indexdef: string }>(`
      SELECT tablename, indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename NOT LIKE '\\_prisma%'
      ORDER BY 1, 2
    `);

    return {
      columns: new Map(
        columns.rows.map((row) => [`${row.table_name}.${row.column_name}`, JSON.stringify(row)]),
      ),
      constraints: new Map(
        constraints.rows.map((row) => [`${row.table_name}.${row.conname}`, row.def]),
      ),
      indexes: new Map(indexes.rows.map((row) => [row.indexname, row.indexdef])),
    };
  } finally {
    await client.end();
  }
}

function compare(kind: string, left: Map<string, string>, right: Map<string, string>): Diff[] {
  const diffs: Diff[] = [];
  for (const [key, value] of left) {
    const other = right.get(key);
    if (other === undefined) {
      diffs.push({ kind, key, sql: value, drizzle: '<missing>' });
    } else if (other !== value) {
      diffs.push({ kind, key, sql: value, drizzle: other });
    }
  }
  for (const [key, value] of right) {
    if (!left.has(key)) {
      diffs.push({ kind, key, sql: '<missing>', drizzle: value });
    }
  }
  return diffs;
}

const sql = await collect(sqlUrl);
const drizzle = await collect(drizzleUrl);

const diffs = [
  ...compare('column', sql.columns, drizzle.columns),
  ...compare('constraint', sql.constraints, drizzle.constraints),
  ...compare('index', sql.indexes, drizzle.indexes),
];

if (diffs.length > 0) {
  console.error(`schema parity FAILED (${diffs.length} differences)`);
  for (const diff of diffs.slice(0, 50)) {
    console.error(`\n[${diff.kind}] ${diff.key}`);
    console.error(`  sql:    ${diff.sql}`);
    console.error(`  drizzle: ${diff.drizzle}`);
  }
  if (diffs.length > 50) console.error(`\n… ${diffs.length - 50} more`);
  process.exit(1);
}

console.log(
  `schema parity OK — ${sql.columns.size} columns, ${sql.constraints.size} constraints, ${sql.indexes.size} indexes`,
);
