# kds-app — Kitchen Display System (SCR-08/09)

Landscape-tablet, glanceable, offline-tolerant.

- **Stack**: React 18 + Vite PWA; portrait-locked off; large-hit-area components (wet hands, hot line)
- **State**: local ticket mirror (IndexedDB) + Socket.IO deltas from `kds:{branchId}` / `station:{branchId}:{station}` rooms; full snapshot via `GET /s/kds/tickets` on (re)connect
- **Ticket aging**: computed client-side from `fired_at` — green < 8 min → amber < 15 → red (thresholds per branch config); no polling loop (UI-19)
- **Offline banner** (UI-26): pending-sync count when WAN down; bumps queue locally, replay idempotently (ADR-006)
- **Expo view** (SCR-09): re-merges station tickets by order for plating; all-station bump with confirm
- **KOT print status** (UI-25): per-ticket printer state chip + reprint action (`POST /s/kds/tickets/{orderId}/reprint`)
