# RMS — Restaurant Management System · Engineering Architecture

Engineered architecture for the platform specified in **RMS Feature & UI Specification v1.0** (voice-first virtual waiter, KDS, multi-branch management). This repo contains the full architecture documentation set plus the deployment/scaffold baseline. **Full target state (P0 → P2)**; TypeScript end-to-end.

> Spec feature IDs (`CUS-*`, `OPS-*`, `MGT-*`, `TEC-*`, `UI-*`, `SCR-*`) are cited throughout so every architectural element traces back to a requirement.

> **Implementation status (2026-11-28):** Phases 1–4 plus the P0/P1 feature completion
> pass are implemented, and the ADR-010…015 migration is complete: `api` is a Hono
> modular monolith (no Nest), `packages/db` is Drizzle-only (Prisma removed), the
> shared agent lives in `packages/ai`, the durable cart and KOT print ledger are
> Postgres-authoritative, and the guest cart/agent clients derive their types from
> `AppType` (ADR-015). `/i/cart/checkout` is version-guarded through `CartService`,
> and the `voice-gateway-cart` consumer pushes `cart.updated` deltas into open voice
> sessions. Stage 5 (PWA alignment) is complete: IndexedDB read mirrors keep the
> menu, floor, open tickets and cart readable across an offline cold reload, and
> the active branch is an explicit, persisted, scope-validated choice rather than
> `branch_ids[0]`.
>
> The four PWAs live in `apps/*`; the shared component/protocol layer in
> `packages/ui-kit`. Admin covers dashboard, menu/QR, inventory, recipes,
> purchasing, floor plan, reservations, reports/insights, CRM/loyalty, reviews,
> settings/RBAC, staffing and merchant payment QR. Guest includes the voice waiter,
> merchant-QR payment/split/tip, receipts and reviews. Staff includes order taking and
> QR claim verification; KDS includes expo consolidation and reprint. Stripe/Razorpay
> remain disabled gateway stubs (ADR-009); settlement is the restaurant's own QR.

## Architecture at a glance

- **Monorepo**: 4 React PWAs (guest, staff, KDS, admin) + Hono modular monolith (`api`) + `worker` (outbox relay + Redis Stream consumers) + `voice-gateway` — one language, one contract package.
- **Real-time backbone**: transactional outbox → Redis Streams → Socket.IO rooms (`kds:{branch}`, `menu:{branch}`, `order:{id}`, …) — 86'd items vanish from menus, tickets age, voice carts mirror taps, all event-driven.
- **Tenancy**: shared schema, `branch_id` + Postgres RLS; org-level menu catalog with per-branch overrides.
- **Voice (Phase 3)**: streaming STT → tool-calling LLM → streaming TTS, Redis FSM, server-side cart via `/i`, per-branch persona, < 1.3 s perceived latency budget.
- **Payments**: merchant-owned payment QR (ADR-009); Stripe/Razorpay adapters are disabled stubs — SAQ-A, no card data ever stored.
- **Offline-first**: PWAs with IndexedDB outbox + idempotent replay; KDS survives WAN outages.

## Documentation index

| Doc                                                                   | Contents                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01 System Context](docs/architecture/01-system-context.md)           | C4 L1: actors, external systems, trust zones, architectural forces                                                                                                                                                                                              |
| [02 Container View](docs/architecture/02-container-view.md)           | C4 L2: stack choices, containers, runtime flows                                                                                                                                                                                                                 |
| [03 Component Views](docs/architecture/03-component-views.md)         | C4 L3: api module map, ordering+KDS flow, tenancy, offline strategy                                                                                                                                                                                             |
| [04 Voice Pipeline](docs/architecture/04-voice-pipeline.md)           | STT→LLM→TTS design, FSM, tools, guardrails, latency budget                                                                                                                                                                                                      |
| [05 Deployment Topology](docs/architecture/05-deployment-topology.md) | on-prem single-branch vs cloud multi-branch, backup/DR                                                                                                                                                                                                          |
| [Data Model](docs/data/01-data-model.md)                              | ER overview, tenancy rules, cluster notes                                                                                                                                                                                                                       |
| [DDL](docs/data/schema.sql)                                           | Complete PostgreSQL 16 schema (~45 tables) incl. RLS                                                                                                                                                                                                            |
| [REST API](docs/contracts/01-rest-api.md)                             | Guest/staff/admin/internal endpoints + webhook handling                                                                                                                                                                                                         |
| [Real-time Channels](docs/contracts/02-realtime-channels.md)          | Socket.IO namespaces, rooms, payloads, delivery guarantees                                                                                                                                                                                                      |
| [Event Catalog](docs/contracts/03-event-catalog.md)                   | 33 domain events: payloads, producers, consumers, idempotency                                                                                                                                                                                                   |
| [Security, RBAC & PCI](docs/security/01-security-rbac-pci.md)         | trust zones, auth, RBAC matrix, SAQ-A scope, privacy                                                                                                                                                                                                            |
| [Capacity & NFR](docs/nfr/01-capacity-nfr.md)                         | SLOs, capacity model, latency budgets, growth triggers                                                                                                                                                                                                          |
| [ADRs](docs/adr/)                                                     | 001 modular monolith · 002 Socket.IO · 003 outbox eventing · 004 RLS tenancy · 005 voice adapters · 006 offline PWA · 007 payments SAQ-A · 009 merchant QR · 010 Hono · 011 Drizzle · 012 shared AI brain · 013 durable cart · 014 print ledger · 015 RPC types |

## Repo layout

```
├── apps/
│   ├── guest-web/        # QR menu + voice waiter PWA        (SCR-01…07)
│   ├── staff-app/        # waiter PWA                        (OPS-01…08)
│   ├── kds-app/          # kitchen display PWA               (SCR-08/09)
│   └── admin-web/        # management dashboard              (SCR-10…17)
├── services/
│   ├── api/              # Hono modular monolith (ADR-010)
│   ├── worker/           # outbox relay + stream consumers   (ADR-003)
│   └── voice-gateway/    # STT/LLM/TTS pipeline              (ADR-005)
├── packages/
│   ├── shared-types/     # event + DTO contracts (zod)
│   ├── db/               # Drizzle schema, migrations, seed
│   └── ui-kit/           # shared components, global UI states
├── infra/
│   ├── nginx/nginx.conf  # TLS, WS upgrade, rate limits
│   ├── prometheus.yml
│   └── scripts/seed.ts   # demo branch fixture (persona "Sabu", branch-2)
├── docs/                 # architecture documentation (index above)
├── docker-compose.yml    # on-prem single-branch stack
└── .env.example
```

## Quick start (Phase 1–3)

```bash
cp .env.example .env                # fill secrets (openssl rand -base64 48)
pnpm install
docker compose up -d postgres redis # dev override publishes 5432/6379
pnpm db:migrate                     # Drizzle migrations as the owner role
pnpm db:seed                        # idempotent demo fixture + Drizzle spec extras
pnpm db:check && pnpm db:drift      # migration journal + schema drift gates
pnpm db:baseline:verify             # disposable DB: migrations, RLS, functions
pnpm verify                         # lint + typecheck + db:check + tests + build
pnpm build && pnpm test:integration # api → outbox → worker + live fake-provider voice
pnpm test:security                  # RBAC, cross-branch IDOR, stale tokens, rate limits
```

> After a local `pnpm db:reset`, flush Redis (`docker exec rms-redis-1 redis-cli FLUSHALL`).
> The outbox id sequence restarts, and a retained `rms:events` stream would reject the
> lower ids; production never resets the sequence.

Run the processes locally (they load the repository `.env`):

```bash
pnpm --filter @rms/api build && node services/api/dist/hono/main.js
pnpm --filter @rms/worker build && node services/worker/dist/main.js
pnpm --filter @rms/voice-gateway build && node services/voice-gateway/dist/main.js
curl -fsS http://localhost:3000/health   # api
curl -fsS http://localhost:3101/health   # worker
curl -fsS http://localhost:3102/health   # voice-gateway
```

The worker owns the outbox relay (`OUTBOX_RELAY_IN_API=false` in compose). Set
`STT_PROVIDER=fake`, `LLM_PROVIDER=fake`, `TTS_PROVIDER=fake` for local development
without provider accounts. `/metrics` is exposed on worker `:3101` and voice `:3102`.

Dev staff accounts are seeded with password `demo1234!` (`waiter@demo.rms`,
`chef@demo.rms`, `manager@demo.rms`, …). The API serves `/g`, `/s`, `/a`, `/i` and
`/webhooks`; the Socket.IO namespaces are `/guest`, `/staff`, `/kds`, `/admin`.

Agent skills for this repository live in `.agents/skills/` — see `AGENTS.md` §4.1 for
which one to load before touching a given area.

All three service Dockerfiles build from the workspace root
(`docker compose build api worker voice-gateway`). The schema is applied by
`pnpm db:migrate`, **not** by the Postgres init mount (which only creates the
non-superuser `rms_app` role). The voice profile is opt-in:
`docker compose --profile voice up -d`.

QR flow: print per-table codes from Admin → Menu & QR Builder (`GET /a/branches/{id}/qr-sheet`) → guest scans `https://{host}/{branchCode}/{tableCode}`.

## Phasing (from spec §6)

- **MVP (P0)**: everything except the `voice` compose profile; voice-gateway slot and internal cart API exist from day one so Phase 2 is an attach, not a rewrite.
- **Phase 2 (P1)**: enable `--profile voice`, offline deepening, self-host packaging.
- **Phase 3 (P2)**: loyalty/reputation/AI-insight modules — already modeled in schema (`loyalty_*`, review inbox endpoints) and event catalog.
