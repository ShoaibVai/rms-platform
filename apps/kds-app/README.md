# kds-app - Kitchen Display System (SCR-08/09)

Landscape-tablet, glanceable, offline-tolerant.

- **Stack**: React 18 + Vite PWA; portrait-locked off; large-hit-area components (wet hands, hot line)
- **State**: local ticket mirror (IndexedDB) + Socket.IO deltas from `kds:{branchId}` / `station:{branchId}:{station}` rooms; full snapshot via `GET /s/kds/tickets` on (re)connect
- **Ticket aging**: computed client-side from `fired_at` - green < 8 min, amber < 15, red (thresholds per branch config); no polling loop (UI-19)
- **Offline banner** (UI-26): pending-sync count when WAN down; bumps queue locally, replay idempotently (ADR-006)
- **Expo view** (SCR-09): re-merges station tickets by order for plating; all-station bump with confirm

## Implemented (Phase 4)

- Chef/expo sign-in, station filter (expo/grill/fry/cold), ticket board with 8/15-minute aging
- Per-line bump with optimistic "pending sync" state; offline bumps replay through the outbox and clear only when the server accepts
- `/kds` socket snapshot + delta invalidation; allergy callouts are unmissable (red, uppercase)
- Reprint/recall endpoints exist in the API; the board currently ships bump + snapshot. Expo merge view is the next slice.

## Running

```bash
pnpm --filter @rms/kds-app dev     # http://127.0.0.1:4103/kds/
```

Demo: `chef@demo.rms` / `expo@demo.rms`, password `demo1234!`.
