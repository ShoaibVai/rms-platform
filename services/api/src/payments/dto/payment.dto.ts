import { PAYMENT_METHODS } from '@rms/shared-types';

export interface PaymentInitDto {
  method: 'card' | 'upi_qr' | 'wallet';
  split?: boolean;
  tip_amount?: string;
}

export interface BillSplitPartDto {
  label: string;
  amount: string;
  item_line_ids?: string[];
}

export interface PaymentSplitDto {
  parts: BillSplitPartDto[];
}

export interface CashClaimDto {
  note?: string;
}

export interface TipDto {
  payment_id: string;
  amount: string;
}

export interface CashCollectedDto {
  amount: string;
}

/** A.2: guest claims they scanned the merchant QR and paid. */
export interface QrClaimDto {
  method_id: string;
  amount?: string;
  tip_amount?: string;
  customer_reference?: string;
}

export interface QrDecisionDto {
  decision: 'confirm' | 'reject';
  amount?: string;
  note?: string;
}

export interface PaymentMethodInputDto {
  id?: string;
  label: string;
  account_name?: string | null;
  account_number?: string | null;
  note?: string | null;
  /** Base64 PNG/JPEG/WebP data URL. */
  qr_image: string;
  is_active?: boolean;
  sort?: number;
}

export interface PutPaymentMethodsDto {
  methods: PaymentMethodInputDto[];
}

/** Kept for the shift reconciliation contract (`counted_cash` uses the same pattern). */
export const PAYMENT_METHOD_VALUES = PAYMENT_METHODS;
