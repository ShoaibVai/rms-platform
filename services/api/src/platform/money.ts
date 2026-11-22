import { Prisma } from '@prisma/client';

/**
 * Money never leaves the process as a float (AGENTS §6).
 * Internally `Prisma.Decimal`; on every wire it is a two-decimal string.
 */
export function money(value: Prisma.Decimal | string | number): string {
  return new Prisma.Decimal(value).toFixed(2);
}

export function quantity(value: Prisma.Decimal | string | number): string {
  return new Prisma.Decimal(value).toFixed(3);
}

export function decimal(value: Prisma.Decimal | string | number): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

/** JSONB i18n dictionaries: { "en": "...", "bn": "..." } (never a bare string). */
export function asI18n(value: Prisma.JsonValue | null | undefined): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return Object.fromEntries(entries);
}

export function asJsonObject(value: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value;
}
