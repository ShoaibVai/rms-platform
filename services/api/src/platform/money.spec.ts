import { describe, expect, it } from 'vitest';
import { money, quantity, asI18n, asJsonObject } from './money.js';

describe('money at the wire boundary (AGENTS §6)', () => {
  it('renders two-decimal strings and never floats', () => {
    expect(money('1120')).toBe('1120.00');
    expect(money(1.005)).toBe('1.01');
    expect(money('-3.5')).toBe('-3.50');
    expect(quantity('4.5')).toBe('4.500');
  });

  it('normalizes i18n dictionaries and JSON objects', () => {
    expect(asI18n({ en: 'Starters', bn: 'স্টার্টার', nested: { x: 1 } })).toEqual({
      en: 'Starters',
      bn: 'স্টার্টার',
    });
    expect(asI18n(null)).toEqual({});
    expect(asJsonObject({ a: 1 })).toEqual({ a: 1 });
    expect(asJsonObject(['nope'])).toEqual({});
  });
});
