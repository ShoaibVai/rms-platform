# ADR-013 — Durable server-side cart + `cart.updated`

**Status**: Accepted · **Date**: 2026-11-24
**Amends**: ADR-005 (server-side cart storage), docs/architecture/04 §3.2

## Context

The cart currently lives only in Redis (`rms:cart:{sessionId}`). A Redis restart
loses in-flight carts, and visual taps do not update the cart the voice agent
reads. `TEC-08` requires anything spoken or tapped to update both views.

## Decision

1. Add `cart_drafts`, `cart_items`, `cart_item_modifiers` (branch RLS).
2. Postgres is authoritative; Redis becomes a read-through cache with `version`.
3. Every cart mutation (guest tap or voice tool) runs in one Drizzle transaction,
   bumps `cart_drafts.version`, and writes a `cart.updated` outbox event.
4. `cart.updated` is delivered to the guest `table:{tableId}` room and to the
   `voice-gateway-cart` consumer group, which pushes `cart.delta` to active
   sessions. Clients ignore stale versions.
5. Checkout requires `cart_version`; a stale submit gets `409` with the current
   cart. This also makes offline replay safe.

## Consequences

**Positive**: tap↔voice sync, Redis-loss recovery, auditable carts, and one
source of truth for totals and allergy flags.

**Negative**: one extra DB write per cart mutation (single-digit ms on LAN);
a new event contract and consumer group; active Redis carts need a one-time
import or an accepted drain during cutover.

**Rejected**: keeping Redis authoritative (fails TEC-08); per-session DB rows
without an event (other devices and the agent stay stale); storing cart state in
the LLM (violates ADR-005 and the no-hallucinated-state rule).
