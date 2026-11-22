# Codebase Structure

**Analysis Date:** 2026-11-22

> **Reality check.** 35 files exist outside `.planning/`. Of those, 29 are Markdown documentation, 1 is SQL DDL (`docs/data/schema.sql`), 1 is a TypeScript stub (`infra/scripts/seed.ts`), 2 are YAML (`docker-compose.yml`, `infra/prometheus.yml`), 1 is an nginx config (`infra/nginx/nginx.conf`), and 1 is an env template (`.env.example`). **There is no `package.json`, no `tsconfig.json`, no lockfile, no bundler config, no `Dockerfile`, and no test file anywhere in the repository.** Every workspace directory (`apps/*`, `services/*`, `packages/*`) contains exactly one `README.md` that documents the intended internal layout; only `packages/shared-types/src/` exists as an (empty) code directory.

## Directory Layout

```text
[rms-platform]/
├── .env.example                    # 12-factor env template (canonical; no duplicate)
├── docker-compose.yml              # on-prem single-branch stack: postgres, redis, api, worker,
│                                   #   voice-gateway(profile), minio, nginx, prometheus/grafana(profile)
├── README.md                       # doc index + at-a-glance architecture + phasing P0→P2
│
├── .planning/
│   └── codebase/                   # this GSD analysis output (ARCHITECTURE.md, STRUCTURE.md)
│
├── apps/                           # 4 React PWAs — README.md only in each, no source
│   ├── guest-web/README.md         #   QR menu + voice waiter PWA (SCR-01…07)
│   ├── staff-app/README.md         #   waiter PWA (SCR-03/04 staff mode)
│   ├── kds-app/README.md           #   kitchen display PWA (SCR-08/09)
│   └── admin-web/README.md         #   management dashboard (SCR-10…17)
│
├── services/                       # 3 backend processes — README.md only in each, no source
│   ├── api/README.md               #   NestJS modular monolith, 18 module dirs described
│   ├── worker/README.md            #   BullMQ consumers + outbox relay
│   └── voice-gateway/README.md      #   STT→LLM→TTS pipeline service
│
├── packages/                       # shared code — no manifests, no build config
│   ├── db/README.md                #   Prisma schema/migrations (schema.prisma absent)
│   ├── shared-types/
│   │   ├── README.md               #   contract source of truth: EVENT_TYPES, EventEnvelope<T>
│   │   └── src/                    #   EMPTY — no events.ts, no zod schemas
│   └── ui-kit/README.md            #   shared React components + Socket.IO client wrapper
│
├── infra/
│   ├── nginx/nginx.conf            # TLS, static PWA aliases, WS upgrade, /voice/ stream proxy, rate limit
│   ├── prometheus.yml              # scrape jobs: api:3000, worker:3101, voice-gateway:3102 + alert notes
│   └── scripts/seed.ts             # demo branch fixture — stub: console.log('TODO: …')
│
└── docs/                           # THE PRIMARY DELIVERABLE (specification, not diagrams-only)
    ├── architecture/               # C4 model
    │   ├── 01-system-context.md    #   L1: actors, external systems, trust zones, forces
    │   ├── 02-container-view.md    #   L2: stack table, containers, 5 runtime flows
    │   ├── 03-component-views.md   #   L3: api module map, ordering+KDS, tenancy, offline
    │   ├── 04-voice-pipeline.md    #   STT→LLM→TTS, conversation FSM, tools, guardrails, latency
    │   └── 05-deployment-topology.md # on-prem vs cloud, CI/CD, backup/DR
    ├── adr/                        # 7 accepted ADRs, all dated 2026-11-22
    │   ├── ADR-001-modular-monolith.md
    │   ├── ADR-002-websocket-realtime.md
    │   ├── ADR-003-outbox-eventing.md
    │   ├── ADR-004-shared-schema-tenancy.md
    │   ├── ADR-005-voice-provider-adapter.md
    │   ├── ADR-006-offline-first-pwa.md
    │   └── ADR-007-payment-abstraction-saqa.md
    ├── contracts/
    │   ├── 01-rest-api.md          #   /g /s /a /i surfaces, webhooks, RFC 9457 errors
    │   ├── 02-realtime-channels.md #   Socket.IO namespaces/rooms/envelope/delivery guarantees
    │   └── 03-event-catalog.md     #   31 domain events: producer, payload, consumers
    ├── data/
    │   ├── 01-data-model.md        #   ER overview, tenancy rules, cluster + indexing notes
    │   └── schema.sql              #   46 tables, 2 RLS policies, indexes — authoritative DDL
    ├── security/
    │   └── 01-security-rbac-pci.md #   trust zones, 4 auth mechanisms, RBAC matrix, SAQ-A, ASVS
    └── nfr/
        └── 01-capacity-nfr.md      #   SLOs, capacity model, latency budgets, growth triggers
```

**Workspace file counts (recursive, excluding `node_modules`/`dist`):**

| Directory | `.ts` | `.tsx` | `.js` | `.json` | `.md` | `.sql` | other | Verdict |
|---|---|---|---|---|---|---|---|---|
| `apps/guest-web/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `apps/staff-app/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `apps/kds-app/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `apps/admin-web/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `services/api/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `services/worker/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `services/voice-gateway/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `packages/shared-types/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 (`src/` empty) | README + empty dir |
| `packages/db/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `packages/ui-kit/` | 0 | 0 | 0 | 0 | 1 | 0 | 0 | README only |
| `infra/` | 1 (stub) | 0 | 0 | 0 | 0 | 0 | 2 (nginx.conf, prometheus.yml) | config + stub |
| `docs/` | 0 | 0 | 0 | 0 | 11 | 1 | 0 | spec (complete) |
| repo root | 1 (stub) | 0 | 0 | 0 | 1 | 0 | 4 config + 2 env | scaffold |

## Directory Purposes

- **`apps/`** — The four client PWAs of the client tier. Each is a self-contained React 18 + Vite PWA per its `README.md`; they share `packages/ui-kit` and `packages/shared-types`. **No source, no manifest, no build config exists** — `apps/*/dist` is referenced by `docker-compose.yml` lines 96-100 but does not exist.
- **`services/`** — The three deployable backend processes. `services/api` is the only place domain logic is meant to live (16 bounded contexts per `docs/architecture/03-component-views.md` §1, 18 directories per `services/api/README.md`); `services/worker` holds every blocking side effect; `services/voice-gateway` holds long-lived audio sessions. **No source, no Dockerfile.**
- **`packages/`** — Cross-cutting shared code. `shared-types` is the declared contract source of truth (event names, `EventEnvelope`, REST DTOs, zod schemas) and is the repo's designed anti-drift mechanism; `db` is meant to hold `schema.prisma` + migrations mirroring `docs/data/schema.sql`; `ui-kit` holds components, the Socket.IO wrapper, global UI states, i18n, and domain widgets. **All three are README-only**, and `packages/shared-types/src/` is an empty directory.
- **`infra/`** — Edge and operations config that is actually runnable: TLS/ingress (`infra/nginx/nginx.conf`), metrics scraping (`infra/prometheus.yml`), demo fixture (`infra/scripts/seed.ts`, a no-op stub).
- **`docs/`** — The substantive deliverable. It is the only place where behavior is specified, and every workspace README defers to it. Treat `docs/data/schema.sql` as the executable source of truth for the data model (46 tables) and `docs/contracts/*` as the frozen API/event contract.
- **`.planning/codebase/`** — GSD analysis output (`ARCHITECTURE.md`, `STRUCTURE.md`); not part of the product.

## Key File Locations

**Entry Points:**
- `docker-compose.yml` — the only orchestration entry; note it `build:`s `./services/api`, `./services/worker`, `./services/voice-gateway` with **no Dockerfiles present** (lines 34, 49, 63), so `docker compose up` cannot complete today.
- `docs/data/schema.sql` — executed by the Postgres container on first boot via the `docker-entrypoint-initdb.d` mount (`docker-compose.yml` line 15).
- `infra/nginx/nginx.conf` — mounted as `/etc/nginx/conf.d/default.conf` (`docker-compose.yml` line 96); defines the `/guest/ /staff/ /kds/ /admin/` static roots (lines 29-32) and the `/g /s /a /i /webhooks` proxy (line 58).
- `infra/scripts/seed.ts` — documented run target `tsx infra/scripts/seed.ts`; body is `console.log('TODO: generated by Prisma seed — see packages/db/README.md')`.
- **Designed but absent:** `services/api/src/main.ts`, `services/worker/src/main.ts`, `services/voice-gateway/src/ws/` (port 3100 per `infra/nginx/nginx.conf` line 48), `apps/*/index.html`, `apps/*/vite.config.ts`, `services/api/nest-cli.json`.

**Configuration:**
- `.env.example` — the canonical env template (`POSTGRES_*`, `JWT_PRIVATE_KEY`, `GUEST_TOKEN_SECRET`, `INTERNAL_SERVICE_TOKEN`, `STRIPE_*`, `RAZORPAY_*`, `STT_*`, `TTS_*`, `LLM_*`, `PRINTER_ENDPOINTS`, `SMTP_URL`, `WHATSAPP_*`, `MINIO_*`, `S3_*`, `OTEL_*`, `LOG_LEVEL`).
- `docker-compose.yml` — profiles `voice` and `observability` gate the optional containers; required secrets use `:?set in .env`.
- `infra/prometheus.yml` — scrape jobs and documented alert thresholds.
- **Absent:** root `package.json` / workspaces manifest, `tsconfig.json` base + per-package extends, `tsconfig` `paths` for `@rms/*`, `.eslintrc`/`eslint.config.*`, prettier, `turbo.json`/`nx.json`, `.github/workflows/*`, `.gitignore`, `vitest`/`playwright` config, `packages/db/schema.prisma`, Prisma migrations folder.

**Core Logic:**
- `docs/data/schema.sql` — 46 tables, 18 `CREATE INDEX` (including `idx_orders_branch_status`, `idx_order_items_routing`, partial `idx_outbox_pending`, BRIN on `order_events(at)` / `audit_logs(occurred_at)`), and RLS enabled on **only** `orders` and `menu_items` (lines 566-575) with `-- (repeat pattern for …)` placeholders for the remaining ~15 tenant tables.
- `docs/adr/ADR-003-outbox-eventing.md` — the eventing spine every feature depends on.
- `docs/architecture/03-component-views.md` §1 — the module map that `services/api/src/` is supposed to mirror.
- `packages/shared-types/README.md` — the only place the 31-name `EVENT_TYPES` tuple and `EventEnvelope<T>` shape are written down (the `src/events.ts` it quotes does not exist).
- `infra/nginx/nginx.conf` — the only non-doc file encoding real architectural constraints (CSP frame allow-list, WS upgrade, buffering-off for audio).

**Testing:**
- **None.** No test file, no test runner config, no fixtures, no CI workflow exists. Testing strategy is documented only, and is unusually specific: contract tests against event-catalog sample payloads (`packages/shared-types/README.md`), a socket-latency p99 gate that blocks release (`docs/adr/ADR-002-websocket-realtime.md`), an automated role×endpoint 403 matrix suite, SAST/ZAP/nightly DAST (`docs/security/01-security-rbac-pci.md` §7), an offline-window chaos harness (`docs/adr/ADR-006-offline-first-pwa.md`), and a Playwright smoke suite plus a 5-minute synthetic QR→order→KDS probe in staging (`docs/architecture/05-deployment-topology.md` §4, `docs/nfr/01-capacity-nfr.md` §4).

## Naming Conventions

**Files:**
- **Docs:** numbered two-digit prefix + kebab topic — `01-system-context.md` … `05-deployment-topology.md` inside a topic folder (`docs/architecture/`, `docs/contracts/`, `docs/data/`, `docs/nfr/`, `docs/security/`). ADRs are `ADR-00N-kebab-title.md` (`docs/adr/ADR-002-websocket-realtime.md`).
- **Designed source files:** kebab-case with a Nest/role suffix — `*.service.ts` (module facade, the only cross-module entry), `*.controller.ts`, `*.module.ts`, `*.gateway.ts` (Socket.IO), `*.guard.ts`, `*.adapter.ts` (providers). Evidence: `services/api/README.md` ("Every module owning data exposes a `*.service.ts` facade"), `services/voice-gateway/README.md` (`adapters/stt/`, `STTAdapter`), `docs/architecture/04-voice-pipeline.md` §3 (`STTAdapter`/`TTSAdapter`/`LLMAdapter`).
- **Designed queues/streams:** kebab-case queues (`outbox-relay`, `report-build`, `retention`) but colon-namespaced Redis keys/streams (`rms:events`, `rms:events:dlq`) — `services/worker/README.md`.
- **Designed event names:** `{aggregate}.{action}`, past tense, snake_case (`order.item_voided`, `payment.captured`, `voice.session_ended`); breaking changes get a `_v2` type suffix (`docs/contracts/03-event-catalog.md` §1).
- **Designed permission keys:** `{module}.{action}` (`orders.void`, `inventory.adjust`) — `docs/security/01-security-rbac-pci.md` §3.
- **Designed DB:** snake_case tables (plural), `*_id` UUID v7 FKs, `NUMERIC(12,2)` money, `JSONB` i18n `{en, bn}` (`docs/data/01-data-model.md` §1).
- **Designed UI/feature IDs:** spec identifiers `CUS-*`, `OPS-*`, `MGT-*`, `TEC-*`, `UI-*`, `SCR-*` are cited in every doc and each workspace README, so code and requirements stay traceable.

**Directories:**
- **Top level is role-based, not layer-based:** `apps/` (client surfaces), `services/` (deployables), `packages/` (shared), `infra/` (ops), `docs/` (spec). One folder per deployable/bounded surface.
- **`services/api/src/` is domain-named and singular** — `ordering`, `menu`, `kds`, `floor`, `payments` — one directory per bounded context, no `controllers/`/`services/` global folders (a vertical-slice/module-per-context layout, not MVC folders). This is the key structural convention: `docs/adr/ADR-001-modular-monolith.md` requires module boundaries to equal future service boundaries, which only works if each module owns its own layer folders.
- **`apps/*/` internals are undesigned** — no per-app subdirectory listing exists beyond the stack notes in `apps/*/README.md`; nothing constrains whether apps use `src/pages/`, `src/features/`, or route-file conventions.
- **`packages/*/src/`** is the intended package root for publishable code; only `packages/shared-types/src/` physically exists (empty).

## Where to Add New Code

**New Feature (backend domain capability):**
- Create the module under `services/api/src/<context>/` following the vertical-slice convention (`<context>.module.ts`, `<context>.controller.ts`, `<context>.service.ts`, plus `dto/`), then register it in the app module. It must (a) write `outbox_events` in the same transaction, (b) emit only through `services/api/src/events/`, and (c) never import another module's Prisma model — `docs/adr/ADR-001-modular-monolith.md`, `services/api/README.md`.
- New event type → add to `packages/shared-types/src/events.ts` (`EVENT_TYPES` + payload interface + zod schema), then document the row in `docs/contracts/03-event-catalog.md` §2 and, if it reaches clients, in `docs/contracts/02-realtime-channels.md`.
- New tenant table → add to `docs/data/schema.sql` **and** `packages/db/schema.prisma`, with an RLS policy in the `-- 12. ROW-LEVEL SECURITY` section (`docs/adr/ADR-004-shared-schema-tenancy.md` requires the policy; the DDL currently leaves most of them as placeholders).
- New endpoint → extend `docs/contracts/01-rest-api.md` in the matching surface section (`/g`, `/s`, `/a`, `/i`) before or with the controller; mutating endpoints must accept `Idempotency-Key`.

**New Component/Module (frontend):**
- Shared component or Socket.IO subscription logic → `packages/ui-kit/` (the Socket.IO wrapper is deliberately centralized there so app code never touches the protocol — `docs/adr/ADR-002-websocket-realtime.md`).
- Surface-specific screen → the relevant `apps/*/` using `packages/ui-kit` primitives and global states (loading/empty/error/toast/connectivity, `packages/ui-kit/README.md`); realtime state must reconcile from the `X-Last-Event-Id` cursor rather than trusting the socket stream.
- New async side effect → a consumer in `services/worker/src/` registered against `rms:events`, idempotent by event id with a 48 h Redis dedupe TTL (`services/worker/README.md`).
- New AI or payment vendor → a new adapter under `services/voice-gateway/src/adapters/{stt,llm,tts}/` or the `payments` module's `PaymentProvider`, selected by config, never by branching in call sites (`docs/adr/ADR-005-voice-provider-adapter.md`, `docs/adr/ADR-007-payment-abstraction-saqa.md`).

**Utilities:**
- Cross-service helpers belong in `packages/shared-types` (contracts/schemas) or `packages/ui-kit` (browser runtime) — two packages only; do not create ad-hoc `utils/` folders inside services until a manifest/workspace setup exists.
- **Bootstrap prerequisite:** before any of the above can compile, the repo needs a root `package.json` with workspaces, a base `tsconfig.json` with `@rms/shared-types` / `@rms/db` / `@rms/ui-kit` path mappings, per-package `package.json` files (none exist), and `Dockerfile`s at `services/api/`, `services/worker/`, `services/voice-gateway/` for `docker-compose.yml` to build.

## Special Directories

- **`docs/`** — Not supplementary: it is the specification and the de-facto source of truth for behavior, since no code exists. Changes to intent belong here first; `docs/data/schema.sql` is executable and is applied automatically on container init, so it is the closest thing to code in the data layer.
- **`packages/shared-types/src/`** — Exists but is **empty**. It is the single most load-bearing missing piece: `EVENT_TYPES`, `EventEnvelope<T>`, REST DTOs, and the zod schemas that api/worker/gateway/all apps are supposed to import are quoted in `packages/shared-types/README.md` but have no file.
- **`apps/*/dist`** — Referenced as nginx volumes (`docker-compose.yml` lines 96-100) but absent; they are build outputs, not committed directories.
- **`.planning/codebase/`** — GSD analysis output only; safe to regenerate.

---
*Structure analysis: 2026-11-22*
