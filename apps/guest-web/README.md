# guest-web - Guest PWA (SCR-01…07)

QR landing → greeting/persona (UI-01…07) → visual menu (SCR-03) or voice conversation (SCR-02) → cart/checkout (SCR-04) → order status (SCR-05) → payment & split (SCR-06) → receipt/review (SCR-07).

- **Stack**: React 18 + TypeScript + Vite + Tailwind + Workbox (PWA + offline, ADR-006)
- **State**: TanStack Query (REST) + zustand store for cart/order; Socket.IO client (`packages/ui-kit`) for `menu:{branch}`, `order:{id}` rooms
- **Offline**: IndexedDB (Dexie) outbox + menu cache keyed by `menu_version` ETag
- **Locale**: `packages/shared-types` i18n dictionaries (bn/en first), RTL-ready layout
- **Voice UI**: microphone permission on demand (UI-06), AudioWorklet PCM capture, transcript/cart panels, agent state indicator (UI-15), text fallback (UI-16)

Key contract references: `docs/contracts/01-rest-api.md` §1, `02-realtime-channels.md` §3.

## Implemented (Phase 4 + feature completion)

- QR bootstrap `?table=<qr_token>` → menu → item/modifiers → cart → order → live status
- The landing route (`/guest/` with no session) is the hero: table-code entry with the
  "scan → order → relax" steps; the printed QR (`/a/branches/{id}/qr-sheet`) encodes the
  hosted origin, not a build-time constant
- **Voice waiter (`/guest/#/voice`)**: persona greeting, push-to-talk PCM capture, transcript, live cart, menu highlighting, quick replies, allergy chips, text fallback, handoff and live 86
- **Merchant QR payment (ADR-009)**: restaurant uploads its own bKash/Nagad/bank QR in Admin → Payments; guest scans, optionally splits the bill and adds a tip, then claims; a waiter confirms and the order closes
- Receipt view + one-tap star review after payment (CUS-05)
- In-waiting panel: WiFi/rewards from org settings and a “guess the dish” mini-game (CUS-03)
- Offline: the order lands in the Dexie outbox with an idempotency key; the pending count stays visible; replay follows the accepted response into the order page
- Socket: `/guest` namespace with replay cursor and snapshot resync; sold-out and menu republish invalidate the menu
- Modifier groups enforce min/max and required selection; allergens are shown before ordering

## Running

```bash
pnpm --filter @rms/guest-web dev     # http://127.0.0.1:4101/guest/
pnpm exec playwright test tests/e2e/offline-replay.spec.ts
```

Seed QR tokens: `qr-branch-1-t01` … `qr-branch-1-t12`. Voice capture is implemented; with
`STT_PROVIDER=fake`/`LLM_PROVIDER=fake`/`TTS_PROVIDER=fake` it runs end to end without
provider accounts (the UI labels the fake TTS as silent).
