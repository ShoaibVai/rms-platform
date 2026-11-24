# ADR-014 — KOT print job ledger + `print.requested`

**Status**: Accepted · **Date**: 2026-11-24

## Context

`OPS-09`/`UI-25` require per-ticket print status and reprint history. Today the
KDS reprint endpoint invents a random `print_log_id` in an audit row and the
worker prints without a durable ledger. A failed printer is only a metric/log.

## Decision

1. Add `print_jobs` (branch RLS): kind, station, status, attempts, target,
   payload hash, requester, error, timestamps.
2. Automatic `order.placed` / `order.item_added` prints create/update job rows in
   the worker.
3. `POST /s/kds/tickets/{orderId}/reprint` inserts a `queued` job and writes
   `print.requested` in the same transaction, then emits the audit row.
4. The `worker-kot-print` consumer owns transitions to `printed` / `partial` /
   `failed` and records the error.
5. The response field is `print_job_id` (replacing the random `print_log_id`).

## Consequences

**Positive**: operators can see printer state and reprint history; failed
printers are queryable, not just logged; reprints are idempotent by job id.

**Negative**: one new event and one durable write per print; printer outage
handling must not block the KDS.

**Rejected**: audit-only print logs (no status/attempts); a second DB-polling
queue (the outbox is already the event bus).
