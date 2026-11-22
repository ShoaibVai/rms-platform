/**
 * Primitive contract types shared by every workspace.
 *
 * Money is always a decimal string on the wire (NUMERIC(12,2) in PostgreSQL).
 * Timestamps are ISO 8601 UTC strings. IDs are UUID strings.
 */
import { z } from 'zod';

/** Decimal money string, exactly two fraction digits: "1120.00". */
export const MONEY_PATTERN = /^-?\d+\.\d{2}$/;
export const moneySchema = z
  .string()
  .regex(MONEY_PATTERN, 'expected a decimal string like "1120.00"');

/** Decimal quantity string with three fraction digits, e.g. "4.500". */
export const QUANTITY_PATTERN = /^-?\d+\.\d{3}$/;
export const quantitySchema = z
  .string()
  .regex(QUANTITY_PATTERN, 'expected a decimal string like "4.500"');

export const uuidSchema = z.string().uuid();
export const isoDateTimeSchema = z.string().datetime({ offset: true });

export const CURRENCIES = ['BDT', 'USD', 'EUR', 'GBP', 'INR', 'AED', 'SAR'] as const;
export const currencySchema = z.enum(CURRENCIES);
export type Currency = z.infer<typeof currencySchema>;

export const LOCALES = ['en', 'bn'] as const;
export const localeSchema = z.enum(LOCALES);
export type Locale = z.infer<typeof localeSchema>;

/** JSONB i18n dictionary: { "en": "Starters", "bn": "স্টার্টার" }. */
export const i18nTextSchema = z.record(localeSchema, z.string());
export type I18nText = z.infer<typeof i18nTextSchema>;

/** Cursor pagination, per docs/contracts/01-rest-api.md. */
export const paginationQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface CursorPage<T> {
  data: T[];
  next_cursor: string | null;
}

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const LAST_EVENT_ID_HEADER = 'X-Last-Event-Id';
