# ADR-006 — Offline-first PWAs with IndexedDB outbox and idempotent sync

**Status**: Accepted · **Date**: 2026-11-22

## Context
TEC-01: order taking, billing, and KDS must continue during internet outages (spec open question #7 — branch networks are unreliable). Guest UX must also survive brief dead zones (basement seating). Surfaces are PWAs (TEC-05), so we control the client.

## Decision
All client apps are **PWAs with a local-first write path**:

1. **Reads**: service worker (Workbox) precaches the app shell; menu, floor plan, and open-ticket snapshots are cached in IndexedDB with version keys (`menu_version` ETag revalidation).
2. **Writes**: mutations go to a local **IndexedDB outbox** first, then attempt network; UI is optimistic and shows a "pending sync" count (UI-43 behavior).
3. **Sync**: every mutation carries a client-generated `Idempotency-Key`; on reconnect the outbox replays in order; server replays are exact (same response) so double-submission is safe.
4. **Real-time catch-up**: socket reconnect sends `X-Last-Event-Id`; the server replays missed outbox events for the client's rooms (7-day window), then the client reconciles its IndexedDB mirrors.
5. **KDS specifics**: ticket mirror persisted locally; bumps are idempotent per line; offline banner (UI-26) shows pending-sync count.

Conflict policy is per mutation family (details in component doc §5): order submit = server-authoritative with 409+suggestions on sold-out; voids = last-write-wins with post-sync manager approval; bumps = idempotent.

## Consequences
**Positive**: WAN outage degrades gracefully instead of halting service; same mechanism covers flaky guest Wi-Fi; on-prem mode (ADR/deployment doc) rides on it natively.
**Negative**: two storage paths to test (integration harness simulates offline windows in CI); server must treat every mutating endpoint as possibly-replayed (all endpoints already accept `Idempotency-Key`); cart totals may briefly differ from server until sync (UI shows pending state).
**Rejected**: native-only offline (loses PWA instant-update, QR-scan zero-install flow); server-side-only state (fails the requirement outright).
