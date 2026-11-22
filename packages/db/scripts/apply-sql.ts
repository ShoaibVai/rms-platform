/**
 * Apply a raw SQL file to the database in DATABASE_URL.
 * Used by the schema-parity check to build the "SQL source of truth" database.
 */
import './load-env.js';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';

const file = process.argv[2];
if (!file) {
  console.error('usage: tsx scripts/apply-sql.ts <file.sql>');
  process.exit(2);
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is required');
  process.exit(2);
}

const sql = await readFile(file, 'utf8');
const client = new Client({ connectionString, options: '-c client_encoding=UTF8' });
await client.connect();
try {
  const encoding = await client.query('SHOW client_encoding');
  console.log(`client_encoding=${encoding.rows[0]?.client_encoding}`);
  await client.query(sql);
  console.log(`applied ${file}`);
} finally {
  await client.end();
}
