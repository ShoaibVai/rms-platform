# ADR-002 — Socket.IO over Redis adapter for real-time (not polling, not raw WS)

**Status**: Accepted · **Date**: 2026-11-22

## Context
Spec hard requirements: KDS ticket latency < 500 ms (OPS-02), 86'd items vanish from guest menus instantly (CUS-02), voice cart sync < 1.5 s perceived, live admin widgets (MGT-01). Clients are PWAs; KDS runs on tablets that sleep/reconnect; delivery must survive api replicas.

## Decision
**Socket.IO with the Redis adapter** (`@socket.io/redis-adapter`) as the single real-time transport, namespaced per surface (`/guest`, `/staff`, `/kds`, `/admin`), rooms per branch/order/station. Event payloads come from the outbox relay (ADR-003) — sockets are a delivery mechanism, not a source of truth.

Key properties:
- Auto-reconnect + `X-Last-Event-Id` replay gives offline/degraded mode for free (ADR-006 depends on this).
- Redis adapter lets any api pod emit into any room — horizontal scale without sticky sessions for staff/KDS/admin (voice WS is sticky, but that's a separate connection).

## Consequences
**Positive**: reconnection, heartbeats, rooms, and fallback transports are solved problems; one fan-out path to test.
**Negative**: Socket.IO protocol lock-in (mitigated: client wrapper in `packages/ui-kit` so the app code doesn't touch it); adapter adds one Redis hop (~1–2 ms, irrelevant vs the 500 ms budget).
**Rejected**: HTTP polling/SSE (latency + connection churn on tablets); raw `ws` (we'd rebuild reconnect/rooms/replay).

## Metrics guardrail
`socket_delivery_seconds` p99 per event type must stay < 300 ms in staging CI; regression blocks release.

## Phase 3 implementation note

The Socket.IO server and the stream → socket consumer remain in `api`; the worker owns
only the relay and side effects (ADR-003 Phase 3 note). The voice-gateway is a raw `ws`
server by design (sticky per session, PCM frames, no Socket.IO) and joins the event bus as
an independent `rms:events` consumer group for `item.sold_out` / `item.restored` only. It
never becomes a second real-time transport for app surfaces.
