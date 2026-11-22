# ADR-003 — Transactional outbox + Redis Streams for domain events

**Status**: Accepted · **Date**: 2026-11-22

## Context
TEC-08 requires that one business action (order placed) atomically updates several views: KDS tickets, guest menu badges, inventory, notifications. Dual writes (DB + queue) drift; a distributed transaction (2PC) is not available across Postgres and Redis, and is overkill at ~5 events/s/branch.

## Decision
**Transactional outbox** into Postgres, relayed to **Redis Streams** (`rms:events`), consumed by consumer groups:

1. Domain transaction writes rows + one `outbox_events` row (same tx).
2. `worker` relay polls pending rows (`WHERE published_at IS NULL`, 200 ms; degrades to `LISTEN/NOTIFY` under load), XADDs to the stream, marks published (idempotent by `outbox_events.id` as stream id → Redis rejects duplicates).
3. Consumers (socket emitter, printers, inventory, notify, loyalty, rollups) run as consumer groups; failures land in `rms:events:dlq` with alerting.

Event contracts live in `docs/contracts/03-event-catalog.md`; schemas in `packages/shared-types`.

## Consequences
**Positive**: no dual-write anomalies; guaranteed at-least-once; natural cursor (`outbox_events.id`) that ADR-006 offline replay reuses; 7-day replay window for free.
**Negative**: eventual consistency between DB write and consumers (≤ 500 ms — inside every spec budget); outbox table needs pruning (7-day job).
**Rejected**: direct Postgres `LISTEN/NOTIFY` to sockets (no durability/replay); Kafka (operational weight unjustified at this scale; Redis already required for queues).

## Phase 2 implementation note (interim relay)

Until `services/worker` lands in Phase 3, the relay runs inside `api` behind
`OUTBOX_RELAY_IN_API` (default `true`). It keeps the same contract — poll uncommitted
rows, `XADD` to `rms:events` with `outbox_events.id` as the stream id, mark
`published_at` — and the socket emitter is a consumer-group member either way. Moving
the relay to the worker is a flag flip plus a process start; no data or contract change.

## Phase 3 implementation note (relay ownership)

- `services/worker` owns the relay. `OUTBOX_RELAY_IN_API` now defaults to `false`; the
  api service keeps the interim relay only as a rollback switch.
- The relay polls 200 ms and also `LISTEN`s on `rms_outbox`, notified by the
  `trg_outbox_notify` trigger (migration `0004_phase3_worker_voice`). The notification
  only shortens commit → stream latency; polling remains the correctness path.
- A Postgres advisory lock (`rms:outbox:relay`) makes multiple worker replicas safe.
- **The stream → Socket.IO bridge stays in `api`.** ADR-002 fixes one Socket.IO server
  inside `api`; putting the emitter in `worker` would require a second server or a
  Redis emitter that duplicates room authorization. The worker owns the relay and the
  side-effect consumers (`kot-print`, `inventory-deduct`, `notify`, `loyalty`,
  `report-rollup`, `retention`), each with its own consumer group.

