import './scripts/load-env.js';
import { defineConfig } from 'drizzle-kit';

/**
 * Drizzle Kit is the schema/migration tool from the baseline onward.
 *
 * - `generate` diffs the TypeScript schema against the migration journal.
 * - `migrate` applies SQL as the owner/migrator role (`MIGRATE_DATABASE_URL`).
 * - RLS policies, functions, triggers and grants are custom SQL migrations.
 * - Roles remain owned by `infra/postgres/init` (`entities.roles: false`).
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/*.ts',
  out: process.env.DRIZZLE_OUT ?? './drizzle',
  dbCredentials: {
    url: process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL ?? '',
  },
  strict: true,
  verbose: true,
  entities: { roles: false },
  migrations: { table: '__drizzle_migrations', schema: 'drizzle' },
});
