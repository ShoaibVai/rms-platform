import { describe, expect, it } from 'vitest';
import { buildKotTicket } from './escpos.js';

describe('ESC/POS KOT formatting', () => {
  it('includes the order, table, quantity and allergy callout', () => {
    const bytes = buildKotTicket({
      kind: 'new',
      orderNo: 'T12-0034',
      tableLabel: 'T12',
      channel: 'qr',
      placedAt: '2026-11-22T12:33:41Z',
      allergyFlags: ['peanuts'],
      items: [
        {
          name: 'Beef Biryani',
          qty: 2,
          station: 'grill',
          notes: 'one without onion',
          allergyCallout: 'PEANUT ALLERGY — GUEST 1',
        },
      ],
    });
    const text = bytes.toString('utf8');

    expect(text).toContain('NEW ORDER');
    expect(text).toContain('T12-0034');
    expect(text).toContain('Table T12');
    expect(text).toContain('2x Beef Biryani');
    expect(text).toContain('ALLERGY: PEANUTS');
    expect(text).toContain('PEANUT ALLERGY');
    expect(text).toContain('one without onion');
    // ESC @ init, feed and cut commands are present.
    expect(bytes.includes(Buffer.from([0x1b, 0x40]))).toBe(true);
    expect(bytes.includes(Buffer.from([0x1d, 0x56, 0x00]))).toBe(true);
  });

  it('marks add-on tickets and handles a missing table', () => {
    const text = buildKotTicket({
      kind: 'add',
      orderNo: 'T09-0002',
      tableLabel: null,
      channel: 'voice',
      placedAt: '2026-11-22T12:40:00Z',
      allergyFlags: [],
      items: [{ name: 'Mango Lassi', qty: 1, station: 'bar' }],
    }).toString('utf8');

    expect(text).toContain('ADD TO ORDER');
    expect(text).toContain('Takeaway / counter');
    expect(text).toContain('1x Mango Lassi');
  });
});
