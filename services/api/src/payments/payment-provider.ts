import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentMethod, PaymentProviderName } from '@rms/shared-types';
import type { AppConfig } from '../config/app-config.service.js';
import { notConfigured } from '../platform/problems.js';

export const PAYMENT_ADAPTERS = Symbol('PAYMENT_ADAPTERS');

export interface GatewaySession {
  gatewaySessionUrl: string | null;
  qrPayload: string | null;
  providerRef: string;
}

export interface PaymentProviderAdapter {
  readonly name: PaymentProviderName;
  readonly method: PaymentMethod;
  isConfigured(): boolean;
  createSession(input: {
    orderId: string;
    branchId: string;
    amount: string;
    currency: string;
  }): Promise<GatewaySession>;
}

export interface SignatureVerifier {
  verifySignature(rawBody: Buffer, header: string | undefined): boolean;
}

function safeEqualHex(expected: string, provided: string): boolean {
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(provided, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * ADR-007: RMS never touches cardholder data. Adapters only create gateway-hosted
 * sessions and verify provider signatures.
 */
export class StripeAdapter implements PaymentProviderAdapter, SignatureVerifier {
  readonly name = 'stripe' as const;
  readonly method = 'card' as const;

  constructor(private readonly config: AppConfig) {}

  isConfigured(): boolean {
    return Boolean(this.config.env.STRIPE_WEBHOOK_SECRET);
  }

  async createSession(_input: {
    orderId: string;
    branchId: string;
    amount: string;
    currency: string;
  }): Promise<GatewaySession> {
    // Session creation needs the Stripe secret key and lands with live payments.
    throw notConfigured('Stripe checkout is not configured for this deployment');
  }

  /** Stripe-Signature: t=<unix>,v1=<hex hmac of `${t}.${body}`>. */
  verifySignature(rawBody: Buffer, header: string | undefined): boolean {
    const secret = this.config.env.STRIPE_WEBHOOK_SECRET;
    if (!secret || !header) return false;
    const parts = new Map(
      header.split(',').map((part) => {
        const [key, value] = part.split('=');
        return [key ?? '', value ?? ''];
      }),
    );
    const timestamp = parts.get('t');
    const signature = parts.get('v1');
    if (!timestamp || !signature) return false;
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody.toString('utf8')}`)
      .digest('hex');
    return safeEqualHex(expected, signature);
  }
}

export class RazorpayAdapter implements PaymentProviderAdapter, SignatureVerifier {
  readonly name = 'razorpay' as const;
  readonly method = 'upi_qr' as const;

  constructor(private readonly config: AppConfig) {}

  isConfigured(): boolean {
    return Boolean(this.config.env.RAZORPAY_WEBHOOK_SECRET);
  }

  async createSession(_input: {
    orderId: string;
    branchId: string;
    amount: string;
    currency: string;
  }): Promise<GatewaySession> {
    throw notConfigured('Razorpay checkout is not configured for this deployment');
  }

  verifySignature(rawBody: Buffer, header: string | undefined): boolean {
    const secret = this.config.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret || !header) return false;
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    return safeEqualHex(expected, header);
  }
}

export class CashAdapter implements PaymentProviderAdapter {
  readonly name = 'cash' as const;
  readonly method = 'cash' as const;

  isConfigured(): boolean {
    return true;
  }

  async createSession(_input: {
    orderId: string;
    branchId: string;
    amount: string;
    currency: string;
  }): Promise<GatewaySession> {
    return { gatewaySessionUrl: null, qrPayload: null, providerRef: `cash-${Date.now()}` };
  }
}

export interface PaymentAdapters {
  stripe: StripeAdapter;
  razorpay: RazorpayAdapter;
  cash: CashAdapter;
}

export function createAdapters(config: AppConfig): PaymentAdapters {
  return {
    stripe: new StripeAdapter(config),
    razorpay: new RazorpayAdapter(config),
    cash: new CashAdapter(),
  };
}
