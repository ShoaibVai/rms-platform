# guest-web — Guest PWA (SCR-01…07)

QR landing → greeting/persona (UI-01…07) → visual menu (SCR-03) or voice conversation (SCR-02) → cart/checkout (SCR-04) → order status (SCR-05) → payment & split (SCR-06) → receipt/review (SCR-07).

- **Stack**: React 18 + TypeScript + Vite + Tailwind + Workbox (PWA + offline, ADR-006)
- **State**: TanStack Query (REST) + zustand store for cart/order; Socket.IO client (`packages/ui-kit`) for `menu:{branch}`, `order:{id}` rooms
- **Offline**: IndexedDB (Dexie) outbox + menu cache keyed by `menu_version` ETag
- **Locale**: `packages/shared-types` i18n dictionaries (bn/en first), RTL-ready layout
- **Voice UI**: microphone permission on demand (UI-06), AudioWorklet PCM capture, transcript/cart panels, agent state indicator (UI-15), text fallback (UI-16)

Key contract references: `docs/contracts/01-rest-api.md` §1, `02-realtime-channels.md` §3.
