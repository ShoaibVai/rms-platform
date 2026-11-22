import { describe, expect, it } from 'vitest';
import { dailyReportKey, moneyToMinorUnits } from './reports.consumer.js';

describe('report rollups', () => {
  it('converts decimal money to integer minor units exactly', () => {
    expect(moneyToMinorUnits('1120.00')).toBe(112_000);
    expect(moneyToMinorUnits('0.05')).toBe(5);
    expect(moneyToMinorUnits('-12.34')).toBe(-1_234);
    expect(() => moneyToMinorUnits('12.3')).toThrow();
  });

  it('keys daily rollups by branch and UTC date', () => {
    expect(dailyReportKey('branch-1', '2026-11-22T23:59:59Z')).toBe(
      'rms:report:daily:branch-1:2026-11-22',
    );
  });
});
