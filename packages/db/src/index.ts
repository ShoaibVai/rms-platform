/**
 * Package root.
 *
 * Prisma is removed: the Drizzle client, schema, tenant helpers and money
 * utilities are the only database surface (ADR-011). Import `@rms/db/drizzle`
 * in new code; this root re-export is kept for package parity only.
 */
export * from './drizzle.js';
