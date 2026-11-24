import { describe, expect, it } from 'vitest';
import { branchPaymentMethodSchema, paymentQrClaimRequestSchema } from './index.js';

/**
 * A.2/ADR-009: the merchant QR is uploaded as a bounded base64 data URL, and a
 * guest claim can carry an equal-split share, tip and banking reference.
 */
const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('merchant payment QR contracts', () => {
  it('accepts a PNG data URL with account details', () => {
    const parsed = branchPaymentMethodSchema.safeParse({
      label: 'bKash',
      account_name: 'RMS Restaurant',
      account_number: '01700000000',
      note: 'Scan and pay the exact amount',
      qr_image: PNG_1PX,
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects a remote URL: the QR is uploaded, not linked', () => {
    const parsed = branchPaymentMethodSchema.safeParse({
      label: 'bKash',
      qr_image: 'https://example.com/qr.png',
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects an image above the 96 KB body budget', () => {
    const parsed = branchPaymentMethodSchema.safeParse({
      label: 'bKash',
      qr_image: `data:image/png;base64,${'A'.repeat(96_001)}`,
    });
    expect(parsed.success).toBe(false);
  });

  it('accepts a split share with a tip and reference', () => {
    const parsed = paymentQrClaimRequestSchema.safeParse({
      method_id: '00000000-0000-4000-8000-000000000001',
      amount: '450.00',
      tip_amount: '45.00',
      customer_reference: 'TXN-123',
    });
    expect(parsed.success).toBe(true);
  });
});
