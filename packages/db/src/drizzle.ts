/**
 * Drizzle entrypoint.
 *
 * Prisma is gone; this module (also re-exported from the package root) owns the
 * client, schema, tenant helpers and money utilities (ADR-011).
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
