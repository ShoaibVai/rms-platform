# ADR-008 - Daily order numbers carry an explicit branch-local business date

**Status**: Accepted — **Date**: 2026-11-22

## Context
`docs/data/schema.sql` documented `orders.order_no` as a "per-branch daily sequence",
but the unique index was `(branch_id, order_no)` with no day component. The API
(`ordering.service.ts › nextOrderNo`) counts today's orders for the branch and restarts
the counter at `0001` on the next local day. On the second day of operation the first
order for a table re-issues e.g. `T12-0001`, and the database rejects it with `23505`.

Two sources disagreed: the schema comment (daily) and the index (never repeats). Per
AGENTS.md §2 the conflict is resolved here before implementation.

## Decision
Add `orders.business_date date NOT NULL` and make the order-number key
`(branch_id, business_date, order_no)`.

- The API computes the date in the **branch's** timezone (`branches` → `organizations.timezone`
  via the branch lookup) and writes it with every order; `CURRENT_DATE` is a safety default
  for seeds/raw SQL only.
- `order_no` itself stays a human-readable short sequence (`T12-0034`); no date enters the
  printed number, so existing contracts and KOT/QR displays are unchanged.
- The advisory lock on `branch_id` still serialises concurrent creates, keeping the
  sequence gap-free without a counter table.

## Consequences
**Positive**: the documented behaviour is now enforceable; day-two orders insert; the
unique index still prevents duplicate numbers. No wire-contract change.

**Negative**: orders need their branch timezone at creation time (already loaded for tax
and currency), and `business_date` must be set by every writer. A writer that omits it
gets the DB session's `CURRENT_DATE`, which may differ from the branch's local day around
midnight — acceptable for fixtures, not for the API.

**Rejected**: deriving the day from `created_at` in the index — the session timezone is
UTC, but Dhaka's day boundary is 18:00 UTC, so an expression index would still collide
across a local-day reset. A counter table was rejected earlier for operational weight.

## Verification
`pnpm db:check && pnpm db:drift` (Drizzle journal + schema drift), `pnpm test:integration`
(order flow writes and reads `business_date`), `pnpm typecheck`.
