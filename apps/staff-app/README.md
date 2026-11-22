# staff-app — Waiter PWA (SCR-03/04 staff mode)

Mobile/tablet order taking (OPS-01, 05), tableside actions (OPS-04), shift/cash close (OPS-08).

- **Stack**: same base as guest-web; shared `packages/ui-kit` components
- **Auth**: JWT (15 min) + silent refresh; role `waiter`
- **Real-time**: `branch:{branchId}` + `help:{branchId}` rooms — new-order alerts, help requests with audible ping (UI-14, OPS-07)
- **Offline-critical**: fire-and-forget order create/fire with IndexedDB outbox (ADR-006); approval requests queue and replay
