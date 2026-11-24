# staff-app - Waiter PWA (SCR-03/04 staff mode)

Mobile/tablet order taking (OPS-01, 05), tableside actions (OPS-04), shift/cash close (OPS-08).

- **Stack**: same base as guest-web; shared `packages/ui-kit` components
- **Auth**: JWT (15 min) + silent refresh; role `waiter`
- **Real-time**: `branch:{branchId}` + `help:{branchId}` rooms - new-order alerts, help requests with audible ping (UI-14, OPS-07)
- **Offline-critical**: fire-and-forget order create/fire with IndexedDB outbox (ADR-006); approval requests queue and replay

## Implemented

- Sign-in (waiter/manager), silent refresh before the 15-minute token expires
- **Order taking** (`/order`): table picker → menu → modifiers/notes → allergy flags → one-tap send + fire; offline creates queue and fire on replay
- **QR payment claims** (`/payments`): verify the guest's banking reference and confirm (order closes) or reject
- Floor plan with zone/table status transitions queued offline
- Manager approval inbox (approve/reject void & comp requests)
- Shift view with cash reconciliation (`counted_cash` → variance) and self-service time clock
- `/staff` socket: human-help alert banner + floor/approval invalidation

## Running

```bash
pnpm --filter @rms/staff-app dev     # http://127.0.0.1:4102/staff/
```

Demo accounts: `waiter@demo.rms` / `manager@demo.rms`, password `demo1234!`.
Order taking from the staff app is live at `/order`; waiters no longer need the guest path
or the API directly. Floor, approvals, payments and cash close are live.
