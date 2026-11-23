import { describe, expect, it } from 'vitest';
import { addMoney, formatMoney, multiplyMoney } from './money.js';

describe('money', () => {
  it('formats decimal strings with the currency symbol and grouping', () => {
    expect(formatMoney('1120.00')).toBe('৳1,120.00');
    expect(formatMoney('1120.5', { currency: 'USD' })).toBe('$1,120.50');
    expect(formatMoney('0.00', { currency: 'XYZ' })).toBe('XYZ 0.00');
    expect(formatMoney('12.345')).toBe('৳12.34');
  });

  it('keeps negatives and zero without float artefacts', () => {
    expect(formatMoney('-5.5')).toBe('-৳5.50');
    expect(addMoney('0.10', '0.20')).toBe('0.30');
    expect(addMoney('1120.00', '-120.00', '0.05')).toBe('1000.05');
  });

  it('multiplies by quantity in minor units', () => {
    expect(multiplyMoney('480.00', 2)).toBe('960.00');
    expect(multiplyMoney('0.10', 3)).toBe('0.30');
    expect(multiplyMoney('-2.50', 2)).toBe('-5.00');
  });
});
