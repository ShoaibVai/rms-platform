import { Decimal } from 'decimal.js';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export { Decimal };

export type DecimalInput = Decimal.Value;

/** Money never leaves the process as a float (AGENTS §6). */
export function money(value: DecimalInput): string {
  return new Decimal(value).toFixed(2);
}

export function quantity(value: DecimalInput): string {
  return new Decimal(value).toFixed(3);
}

export function decimal(value: DecimalInput): Decimal {
  return new Decimal(value);
}

export function addMoney(...values: DecimalInput[]): string {
  let total = new Decimal(0);
  for (const value of values) total = total.plus(value);
  return total.toFixed(2);
}

/** JSONB i18n dictionaries: { "en": "...", "bn": "..." } (never a bare string). */
export function asI18n(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

export function asJsonObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
