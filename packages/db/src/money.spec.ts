import { describe, expect, it } from 'vitest';
import { addMoney, Decimal, money, quantity } from './money.js';

describe('money helpers', () => {
  it('formats decimal strings without floating point drift', () => {
    expect(money('1120')).toBe('1120.00');
    expect(money(new Decimal('0.1').plus('0.2'))).toBe('0.30');
    expect(addMoney('0.10', '0.20')).toBe('0.30');
    expect(quantity('4.5')).toBe('4.500');
  });

  it('rounds half up at the wire boundary', () => {
    expect(money('1.005')).toBe('1.01');
    expect(money('-1.005')).toBe('-1.01');
  });
});
