# api — NestJS modular monolith (ADR-001)

Modules (bounded contexts; no cross-module table writes — see `docs/architecture/03-component-views.md` §1):

```
services/api/src/
├── auth/            # JWT, refresh rotation, guest-token guard, RBAC permission guard
├── tenancy/         # orgs, branches, RLS context middleware (sets rms.branch_ids per tx)
├── menu/            # catalog + modifier groups + branch overrides (86-ing), publish/versioning
├── qr/              # table QR tokens, session bootstrap, QR-sheet PDF
├── ordering/        # cart→order, fire, void/comp, approvals, bill split
├── kds/             # station routing, bump, expo consolidation, recall/reprint
├── floor/           # zones, tables, status FSM, waitlist
├── reservations/    # slots, double-booking guard (unique branch+table+slot)
├── inventory/       # movements ledger, branch stock, low-stock
├── recipes/         # ingredient mapping, plate cost, margin
├── procurement/     # suppliers, POs, goods receipts
├── crm/             # guests, segmentation, loyalty ledger, reviews inbox
├── staffing/        # roles, schedules, time clock, shifts, tips
├── payments/        # provider adapters (stripe/razorpay/cash), webhooks, refunds
├── reports/         # KPI, P&L, heatmap, custom builder (read-replica routed)
├── audit/           # append-only audit log interceptor
├── events/          # outbox writer (unit-of-work), Socket.IO gateways, stream relay API
└── internal/        # /i surface for voice-gateway + workers (service token)
```

Conventions:

- Controller → guard (JWT/permission + branch scope) → service (tx: domain + outbox) → Prisma.
- Every mutation writes `outbox_events` in-transaction (ADR-003).
- `events/` owns all Socket.IO namespaces; other modules never emit sockets directly.
- CI architecture lint: module import graph acyclic; no Prisma model imported across module boundaries.

## Implemented in Phase 2

| Module     | Surface                                                                                                | Notes                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `auth`     | `/s/auth/*`, `/s/me`, `/a/branches/:id/switch`                                                         | argon2id login, 15 min RS256 access token, rotating refresh with reuse detection, guest HMAC token, service token         |
| `qr`       | `POST /g/session`                                                                                      | QR bootstrap through `rms_guest_session_lookup` (SECURITY DEFINER)                                                        |
| `menu`     | `/g/menu*`, `/a/menu*`, `/a/branches/:id/overrides/*`, `/a/branches/:id/qr-sheet`                      | effective menu `menu_items ⨝ branch_menu_overrides`, ETag on `menu_version`, 86/reinstate events, SVG QR sheet            |
| `ordering` | `/g/orders*`, `/s/orders*`, `/s/approvals*`, `/g/human-help`                                           | idempotent create, sold-out `409 + suggestions[]`, immutable line snapshots, daily `order_no`, fire/void/comp + approvals |
| `kds`      | `/s/kds/*`                                                                                             | tickets snapshot, idempotent bump → `order.ready`, recall, reprint audit                                                  |
| `floor`    | `/s/floor`, `/s/tables/:id`, `/s/shifts/*`                                                             | status FSM, open-order refs, cash variance on shift close                                                                 |
| `payments` | `/g/orders/:id/pay/*`, `/g/orders/:id/receipt`, `/s/orders/:id/cash-collected`, `/webhooks/payments/*` | hosted-checkout adapters (stripe/razorpay/cash), signature-verified idempotent webhooks, split bill, tips                 |
| `internal` | `/i/cart*`, `/i/menu/*`, `/i/human-help`                                                               | Redis-backed server-side cart, voice checkout (`channel: voice`)                                                          |
| `tenancy`  | `/a/branches*`                                                                                         | branch create/update/list, re-scoped token switch (in `auth`)                                                             |
| `events`   | Socket.IO `/guest /staff /kds /admin`                                                                  | outbox writer (zod-validated), interim relay (`OUTBOX_RELAY_IN_API`), stream emitter, replay via `last_event_id`          |
| `audit`    | —                                                                                                      | append-only audit rows written inside the same transaction                                                                |

Not yet implemented (later phases): `reservations`, `inventory`, `recipes`, `procurement`,
`crm`, `staffing`, `reports`. Their tables and contracts already exist.

Run:

```bash
pnpm --filter @rms/api build && node services/api/dist/main.js
pnpm --filter @rms/api dev        # tsx watch
```
