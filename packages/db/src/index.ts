/**
 * Legacy package root.
 *
 * Existing Nest/Prisma services still import `@rms/db`. New Drizzle code must
 * import `@rms/db/drizzle`. The root is switched to Drizzle in the API stage,
 * at which point this file is deleted.
 */
export * from './prisma.js';
