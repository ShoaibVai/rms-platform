/**
 * Money formatting (AGENTS §6): never a float on the wire.
 *
 * The implementations moved to `@rms/db/drizzle` (ADR-011) so the API, worker and
 * scripts share one decimal configuration. This module keeps the platform import
 * path stable for existing callers.
 */
export { asI18n, asJsonObject, decimal, money, quantity } from '@rms/db/drizzle';
