# ADR-007 — Payment abstraction with gateway tokenization (no card data, SAQ-A scope)

**Status**: Accepted · **Date**: 2026-11-22

## Context
TEC-03 requires multiple providers (Stripe, Razorpay, …) per market (spec open question #5 — provider choice varies by region), tableside payment and bill split (CUS-04), tips (MGT-07), and PCI-DSS-compliant handling (TEC-09) without the cost of full PCI certification on a small team.

## Decision
1. **Never touch PANs**: guests pay via gateway-hosted checkout (redirect or provider SDK iframe). RMS receives only webhooks + a `provider_ref` token. Target assessment: **SAQ-A**.
2. A `PaymentProvider` interface in the `payments` module: `createSession`, `verifyWebhook`, `refund`, `parseMethod`. Adapters: `stripe`, `razorpay`, `cash`. New market = new adapter behind the same REST contract (`/g/orders/{id}/pay/init`).
3. Webhooks are the settlement source of truth: signature-verified, stored in `webhook_events` for idempotency, then translated into `payment.captured` events (ADR-003) — UI closes from the event, not the redirect.
4. Bill split maps to N partial `payments` rows against one order; order closes when sum(captured) ≥ total.
5. Cash payments are a first-class `provider='cash'` flow tied to shift reconciliation (OPS-08), not an afterthought.

## Consequences
**Positive**: PCI scope stays minimal; per-market provider choice with zero guest-facing change; webhook idempotency prevents double-charging on retries.
**Negative**: UX depends on provider-hosted pages (no fully custom payment form — accepted trade-off); refund edge cases differ per provider (each adapter ships a conformance test suite); split bills with mixed providers need one reconciliation report (built in reports module).
**Rejected**: API-integrated card capture (full PCI-DSS burden); single provider (blocks multi-market, spec open question).
