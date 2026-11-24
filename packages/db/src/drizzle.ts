/**
 * Drizzle entrypoint (new).
 *
 * Kept as a subpath while the Nest API/worker are still on Prisma. At the end
 * of the migration this becomes the package root and `./prisma` is deleted.
 */
export * from './client.js';
export * from './tenant.js';
export * from './money.js';
export * from './schema/index.js';
export * from './zod.js';

/**
 * Re-export the query operators from the same Drizzle instance that owns the
 * schema. Consumers must not import `drizzle-orm` directly: pnpm can resolve a
 * second copy with a different peer graph, which breaks column typings.
 */
export {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
