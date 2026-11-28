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

## Staff ordering is deliberately not this cart

The durable cart is keyed by `cart_drafts.guest_session_id` (NOT NULL, unique) and
models a **guest pre-order draft**. Staff order taking is a different flow: a staff
actor, an assigned table, server-authoritative pricing and an immediate fire. It
stays on `POST /s/orders` + `POST /s/orders/{id}/fire` (offline replay through the
Dexie outbox, one idempotency key per draft). Adding a second cart scope to
`cart_drafts` would duplicate state and blur the guest/staff actor boundary for no
product gain.

Consequences: staff and guest orders converge on the same `orders` table and the
same outbox events, but only the guest pre-order draft is mutable server-side. The
staff request/response types still derive from `AppType` (ADR-015), so the wire
contract stays checked.
