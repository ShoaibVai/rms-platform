import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema/index.js';

/**
 * Drizzle database client.
 *
 * Runtime connections must use `rms_app` (non-owner, no BYPASSRLS). Never
 * interpolate tenant values into SQL; use `withTenant` so `rms.org_id` and
 * `rms.branch_ids` are transaction-local.
 */
export type Database = NodePgDatabase<typeof schema>;
export type DatabaseClient = Database & { $client: Pool };

export interface CreateDatabaseOptions {
  connectionString?: string;
  max?: number;
  applicationName?: string;
}

export function createDatabase(options: CreateDatabaseOptions = {}): DatabaseClient {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to create the Drizzle client');
  }

  const pool = new Pool({
    connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'rms',
  });

  return drizzle(pool, { schema }) as DatabaseClient;
}

let shared: DatabaseClient | undefined;

/** Process-wide client for long-running services. Scripts should create their own. */
export function getDatabase(): DatabaseClient {
  shared ??= createDatabase();
  return shared;
}

export async function closeDatabase(client: DatabaseClient = getDatabase()): Promise<void> {
  await client.$client.end();
  if (client === shared) shared = undefined;
}

export { schema };
