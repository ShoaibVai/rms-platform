import { describe, expect, it } from 'vitest';
import { businessDate, businessDateAsDate } from './time.js';

/**
 * ADR-008: order numbers reset on the branch's local day. Dhaka is UTC+6, so the
 * day rolls over at 18:00 UTC - the boundary the old created_at-based check got
 * wrong by mixing UTC and local dates.
 */
describe('businessDate', () => {
  it('rolls over at the branch local midnight, not UTC midnight', () => {
    expect(businessDate('Asia/Dhaka', new Date('2026-11-21T17:59:59Z'))).toBe('2026-11-21');
    expect(businessDate('Asia/Dhaka', new Date('2026-11-21T18:00:00Z'))).toBe('2026-11-22');
  });

  it('returns the UTC calendar day for UTC branches', () => {
    expect(businessDate('UTC', new Date('2026-11-22T23:30:00Z'))).toBe('2026-11-22');
  });

  it('falls back to UTC for an unknown timezone instead of throwing', () => {
    expect(businessDate('Not/AZone', new Date('2026-11-22T10:00:00Z'))).toBe('2026-11-22');
  });

  it('converts the business date to a UTC-midnight Date for Prisma @db.Date', () => {
    expect(businessDateAsDate('2026-11-22').toISOString()).toBe('2026-11-22T00:00:00.000Z');
  });
});
