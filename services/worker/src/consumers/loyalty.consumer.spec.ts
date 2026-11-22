import { Prisma } from '@rms/db';
import { describe, expect, it } from 'vitest';
import { pointsForTotal, tierForPoints } from './loyalty.consumer.js';

const policy = { pointsPerCurrencyUnit: 1, silverPoints: 1_000, goldPoints: 5_000 };

describe('loyalty policy', () => {
  it('floors points and never returns a negative accrual', () => {
    expect(pointsForTotal(new Prisma.Decimal('1120.99'), policy)).toBe(1120);
    expect(pointsForTotal(new Prisma.Decimal('0.00'), policy)).toBe(0);
    expect(pointsForTotal(new Prisma.Decimal('-5.00'), policy)).toBe(0);
  });

  it('maps balances to tiers at the documented thresholds', () => {
    expect(tierForPoints(0, policy)).toBe('bronze');
    expect(tierForPoints(999, policy)).toBe('bronze');
    expect(tierForPoints(1_000, policy)).toBe('silver');
    expect(tierForPoints(4_999, policy)).toBe('silver');
    expect(tierForPoints(5_000, policy)).toBe('gold');
  });
});
