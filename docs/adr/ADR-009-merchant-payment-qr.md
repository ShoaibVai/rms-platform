# ADR-009 — Merchant-owned payment QR (no gateway)

**Status:** Accepted (2026-11-23)
**Amends:** ADR-007 (gateway-hosted card checkout)

## Context

ADR-007 assumed a hosted payment gateway (Stripe/Razorpay) for CUS-04. The product
decision is now that RMS will **not integrate any payment gateway**. Each restaurant
uploads its own payment QR (bKash, Nagad, bank app, etc.); the guest scans it with their
banking app, pays the restaurant directly, and a staff member confirms the transfer.

This removes gateway onboarding, settlement fees and card-data scope, but it makes
settlement manual and removes provider webhooks as the source of truth.

## Decision

1. A branch may store up to 10 **merchant payment methods** (`branch_payment_methods`):
   label, account name/number, guest instruction and a QR image as a base64 data URL.
   Images are limited to 96 KB after client-side resize (PNG/JPEG/WebP only).
2. The guest reads `GET /g/orders/{id}/pay/options` and sees the active methods plus the
   amount still payable. There is no redirect and no card form anywhere in RMS.
3. The guest claims a payment with `POST /g/orders/{id}/pay/qr-claim`, optionally for an
   equal share (`2/3/4 ways`) and with a tip and banking reference.
4. A claim creates a `payments` row with `provider = 'qr'`, `method = 'upi_qr'`,
   `status = 'pending'`, `customer_reference` and `claimed_at`. No money is considered
   captured until a staff member confirms.
5. Staff verify the banking app and call `POST /s/payments/{paymentId}/decide`
   (`confirm` captures and closes the order when settled; `reject` marks it failed).
6. Pending QR claims are netted out of the payable amount for 15 minutes so two guests
   at one table cannot both claim the full bill.
7. Cash remains a first-class fallback (`/pay/cash-claim` + `/s/orders/{id}/cash-collected`).

## Security & compliance

- No PAN, CVV or cardholder data ever enters RMS; SAQ-A scope is reduced further.
- QR images are branch-scoped under RLS and served only to guests of the active branch.
- Staff confirmation is an authorized mutation (`orders.fire`) and is written to
  `audit_logs`; the captured event is `payment.captured`.
- The QR image is merchant-owned and must not contain sensitive credentials beyond what
  the restaurant already publishes for receiving payments.

## Consequences

- Settlement is manual; staff must match a reference against the banking app.
- The Stripe/Razorpay adapters stay in the codebase but are disabled; if a gateway is
  reintroduced, it is an additive adapter, not a rewrite.
- Refunds remain manual (no `refund.issued` flow in this ADR).
- The payment QR lives per branch, so multi-branch restaurants configure each outlet.
