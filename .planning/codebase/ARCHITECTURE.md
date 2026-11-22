# Architecture

**Analysis Date:** 2026-11-22

> **Reality check first.** This repository contains **architecture documentation plus a deployment/scaffold baseline — no application source code**. There is no `package.json`, no `tsconfig.json`, no lockfile, no `Dockerfile`, no test file, and no `.ts`/`.tsx` file other than one stub seed (`infra/scripts/seed.ts`, a single `console.log('TODO: …')`). Every workspace directory (`apps/*`, `services/*`, `packages/*`) contains **exactly one `README.md`** that describes the intended internal file layout; `packages/shared-types/src/` exists but is empty.
>
> Throughout this document, **Designed** = stated in `docs/` or a workspace `README.md`; **Present** = an actual file in the repo. `docs/` is the authoritative specification; the code is not yet written.

## Pattern Overview

**Overall:** Designed as a **layered modular monolith with a shared TypeScript contract package and an event-driven real-time backbone** (C4 model documented in `docs/architecture/01-system-context.md` … `docs/architecture/05-deployment-topology.md`). Currently implemented as a **specification-only ("docs-first") baseline**.

**Key Characteristics:**
- **One deployable API, three processes.** `services/api` is a NestJS modular monolith with 16 bounded-context modules; only `worker` (blocking I/O: printers, messaging, reports) and `voice-gateway` (long-lived audio WebSockets) are carved out — `docs/adr/ADR-001-modular-monolith.md`, `services/api/README.md`.
- **Monorepo, no workspace tooling yet.** Four React PWAs + three services + three packages are laid out by folder convention only; no root `package.json`, no workspaces field, no `tsconfig` path aliases exist to enforce the `@rms/*` contract package boundary. The intended import name (`packages/shared-types`, `packages/ui-kit`) is described but **unbound** — `packages/shared-types/README.md`, `packages/ui-kit/README.md`.
- **Transactional outbox is the single integration seam.** Domain writes and an `outbox_events` row commit in one transaction; `worker` relays to Redis Streams `rms:events`; consumers fan out to printers, inventory, notifications, loyalty, and Socket.IO rooms — `docs/adr/ADR-003-outbox-eventing.md`, `docs/contracts/03-event-catalog.md`.
- **Shared-schema multi-tenancy with defense-in-depth.** `branch_id` / `org_id` discriminator columns plus Postgres RLS keyed on `current_setting('rms.branch_ids')` — `docs/adr/ADR-004-shared-schema-tenancy.md`, `docs/data/schema.sql`.
- **Offline-first clients.** IndexedDB outbox + `Idempotency-Key` replay + `X-Last-Event-Id` socket catch-up — `docs/adr/ADR-006-offline-first-pwa.md`.
- **Third-party edges behind narrow adapters.** `STTAdapter`/`LLMAdapter`/`TTSAdapter` (voice) and `PaymentProvider` (payments) so vendors are per-branch config, not code — `docs/adr/ADR-005-voice-provider-adapter.md`, `docs/adr/ADR-007-payment-abstraction-saqa.md`.
- **Two deployment shapes from one image set:** on-prem `docker-compose.yml` (present) and cloud K8s/ECS (designed only, `docs/architecture/05-deployment-topology.md`).

## Layers

**1. Client / Presentation Tier (PWAs)** — Designed, not yet implemented.
- **Purpose:** Guest ordering UI (tap + voice), waiter order taking, kitchen display, management dashboard.
- **Location:** `apps/guest-web/`, `apps/staff-app/`, `apps/kds-app/`, `apps/admin-web/` — each contains only `README.md`.
- **Contains (designed):** React 18 + TypeScript + Vite; guest also Workbox PWA, Dexie IndexedDB, AudioWorklet PCM capture (`apps/guest-web/README.md`); admin adds TanStack Router/Table + Recharts (`apps/admin-web/README.md`); KDS is a landscape tablet app with client-side ticket aging (`apps/kds-app/README.md`).
- **Depends on:** `packages/ui-kit` (Socket.IO client wrapper, global UI states, i18n — `packages/ui-kit/README.md`), `packages/shared-types`, guest `/g`, staff `/s`, admin `/a` REST surfaces and `/guest|/staff|/kds|/admin` Socket.IO namespaces (`docs/contracts/02-realtime-channels.md`).
- **Used by:** end users (guest, waiter, chef/expo, manager, owner — `docs/architecture/01-system-context.md` §3).

**2. Edge / Ingress Tier** — Config present, no built artifacts.
- **Purpose:** TLS termination, static PWA hosting, REST reverse proxy, WebSocket upgrade, rate limiting, security headers.
- **Location:** `infra/nginx/nginx.conf` (single authoritative copy).
- **Contains:** `limit_req_zone … rate=20r/s` (line 6), four static aliases `/guest/ /staff/ /kds/ /admin/` (lines 29-32), Socket.IO upgrade proxy to `http://api:3000` (lines 35-42), `/voice/` streaming proxy to `http://voice-gateway:3100` with `proxy_buffering off` (lines 47-55), REST proxy for `^/(g|s|a|i|webhooks)/` (lines 58-62), CSP allowing only Stripe/Razorpay checkout frames (line 24).
- **Depends on:** `docker-compose.yml` volume mounts of `./apps/*/dist` (lines 96-100) — **those directories do not exist yet**, so nginx would serve 404s.
- **Used by:** all four PWAs and the voice stream.

**3. Application Tier (private)** — Designed, not yet implemented.
- **Purpose:** Domain logic and orchestration.
- **Location:** `services/api/`, `services/worker/`, `services/voice-gateway/` — each contains only `README.md`.
- **Contains (designed):**
  - `services/api/src/` — 18 directories per `services/api/README.md` (16 bounded contexts + `events/` + `internal/`): `auth`, `tenancy`, `menu`, `qr`, `ordering`, `kds`, `floor`, `reservations`, `inventory`, `recipes`, `procurement`, `crm`, `staffing`, `payments`, `reports`, `audit`, `events`, `internal`. Note the drift: `docs/architecture/03-component-views.md` §1 lists 16 modules without `recipes`/`internal`, while `services/api/README.md` lists 18.
  - `services/worker/src/` — consumer set: `outbox-relay`, `rms:events` stream group (`socket-emitter`, `kot-print`, `inventory-deduct`, `notify`, `loyalty`), `report-build`, `retention` (`services/worker/README.md`).
  - `services/voice-gateway/src/` — `ws/`, `fsm/`, `adapters/{stt,llm,tts}/`, `agent/`, `analytics/` (`services/voice-gateway/README.md`).
- **Depends on:** PostgreSQL (`packages/db`, `docs/data/schema.sql`), Redis 7 (BullMQ + Streams + Socket.IO adapter — `docs/architecture/02-container-view.md` §1), object storage MinIO/S3 (`docker-compose.yml` lines 80-88), AI/payment providers.
- **Used by:** nginx; `voice-gateway` → `api` `/i` internal surface only (`services/voice-gateway/README.md`, `docs/contracts/01-rest-api.md` §4).

**4. Contract / Shared Tier** — Designed, one empty directory.
- **Purpose:** Single source of truth for REST DTOs, event payloads, WS messages, and shared UI components.
- **Location:** `packages/shared-types/` (has an empty `src/`), `packages/ui-kit/`.
- **Contains (designed):** `packages/shared-types/src/events.ts` with an `EVENT_TYPES` const tuple of 31 event names, `EventEnvelope<T>` (`id`, `type`, `branch_id`, `occurred_at`, `payload`), and payload interfaces such as `OrderPlacedPayload` — sample shown in `packages/shared-types/README.md`; zod schemas for the same. `packages/ui-kit` owns the typed Socket.IO subscription wrapper with `X-Last-Event-Id` replay.
- **Depends on:** nothing (leaf); zod (designed).
- **Used by:** `services/api`, `services/worker`, `services/voice-gateway`, all four apps (`packages/shared-types/README.md`).

**5. Data Tier** — DDL present, ORM layer absent.
- **Purpose:** System of record.
- **Location:** `docs/data/schema.sql` (46 `CREATE TABLE` statements — the authoritative DDL), `packages/db/README.md` (Prisma layer, no `schema.prisma` file present).
- **Contains:** tenancy (`organizations`, `branches`), identity (`staff_users`, `roles`, `permissions`, `role_permissions`, `staff_branch_roles`, `refresh_tokens`), floor (`floor_zones`, `restaurant_tables`), menu (`menu_categories`, `menu_items`, `modifier_groups`, `modifiers`, `menu_item_modifier_groups`, `branch_menu_overrides`), inventory/procurement (`suppliers`, `ingredients`, `recipes`, `recipe_items`, `branch_inventory`, `inventory_movements`, `purchase_orders`, `purchase_order_items`), CRM (`guests`, `reservations`, `loyalty_accounts`, `loyalty_transactions`), ordering (`orders`, `order_items`, `order_item_modifiers`, `order_events`, `manager_approvals`, `human_help_requests`), payments (`payments`, `bill_splits`, `webhook_events`), staffing (`shifts`, `time_entries`, `schedules`, `tip_pool_entries`), voice (`voice_sessions`, `voice_turns`), platform (`outbox_events`, `audit_logs`).
- **Depends on:** PostgreSQL 16, `pgcrypto`, `citext` (`docs/data/schema.sql` lines 8-9).
- **Used by:** `api` (Prisma), `worker`, `voice-gateway` (analytics writers), `docker-compose.yml` init mount (line 15).

**6. Orchestration / Infrastructure Tier** — Present, incomplete.
- **Purpose:** Local and on-prem single-branch deployment.
- **Location:** `docker-compose.yml`, `.env.example`, `infra/prometheus.yml`, `infra/scripts/seed.ts`.
- **Contains:** services `postgres`, `redis`, `api`, `worker`, `voice-gateway` (profile `voice`), `minio`, `nginx`, `prometheus`/`grafana` (profile `observability`); named volumes `pgdata`, `redisdata`, `miniodata` (`docker-compose.yml` lines 116-119). **Every application service uses `build: ./services/*` but no `Dockerfile` exists in any of those directories**, so the stack cannot currently build.
- **Depends on:** `.env` values (`POSTGRES_PASSWORD`, `JWT_PRIVATE_KEY`, `GUEST_TOKEN_SECRET`, `INTERNAL_SERVICE_TOKEN`, `MINIO_ROOT_PASSWORD` are `:?` required — lines 10, 38-40, 85).
- **Used by:** operators; `docs/architecture/05-deployment-topology.md` §2.

**7. Documentation Tier** — Present and complete.
- **Purpose:** The actual deliverable of this repo: the engineering specification.
- **Location:** `docs/architecture/01-system-context.md`, `02-container-view.md`, `03-component-views.md`, `04-voice-pipeline.md`, `05-deployment-topology.md`; `docs/adr/ADR-001…007`; `docs/contracts/01-rest-api.md`, `02-realtime-channels.md`, `03-event-catalog.md`; `docs/data/01-data-model.md` + `schema.sql`; `docs/security/01-security-rbac-pci.md`; `docs/nfr/01-capacity-nfr.md`.
- **Contains:** C4 L1-L3 views, 7 accepted ADRs (all dated 2026-11-22), REST/realtime/event contracts, DDL, RBAC matrix, PCI scope, SLOs.
- **Depends on:** nothing.
- **Used by:** every workspace `README.md` cross-references it; it is the only description of intended behavior that exists.

## Data Flow

**Tap order (guest PWA → kitchen)** — Designed (`docs/architecture/02-container-view.md` §4.1, `03-component-views.md` §2):
1. Guest PWA posts `POST /g/orders` with `Idempotency-Key` (`docs/contracts/01-rest-api.md` §1).
2. `ordering` module validates availability, opens a Postgres transaction, writes `orders` / `order_items` / `order_events` **and one `outbox_events` row**, commits (`docs/adr/ADR-003-outbox-eventing.md`).
3. `worker` outbox relay polls `WHERE published_at IS NULL` (200 ms) and `XADD`s to Redis Stream `rms:events` (`services/worker/README.md`).
4. Consumer group fans out: `socket-emitter` pushes `order.placed` to `kds:{branch}` and `branch:{branch}` rooms; `kot-print` sends ESC/POS to `PRINTER_ENDPOINTS`; `inventory-deduct` decrements recipes.
5. `order.fired` produces one `kds.ticket.routed` per prep station (`grill|fry|cold|bar|pastry|expo`); bumping the last active line emits `order.ready` → guest status screen (`docs/architecture/03-component-views.md` §2).

**Voice order (Phase 2)** — Designed (`docs/architecture/04-voice-pipeline.md` §1-§3, `02-container-view.md` §4.3):
1. Guest PWA AudioWorklet streams 16 kHz PCM16 over `WSS /voice/stream` to `voice-gateway`.
2. `voice-gateway` FSM (Redis, TTL 30 min) drives `IDLE→LISTENING→TRANSCRIBING→THINKING→TOOLCALL→SPEAKING`, with barge-in cancelling TTS.
3. STT adapter (Deepgram streaming) → LLM tool-calling agent with the effective branch menu injected into the system prompt (~2–4k tokens, refreshed on `item.sold_out`).
4. Tools (`add_item`, `get_cart`, `check_availability`, `request_human`, `checkout`, …) execute against `api` `/i` internal endpoints using the service token — **the agent never touches the DB**, and the cart lives in Redis `cart:{sessionId}`, persisted to `orders` with `channel='voice'` at checkout.
5. TTS adapter streams sentence chunks back; cart/menu deltas reach the PWA both over the voice socket and via Socket.IO rooms, giving a single order pipeline regardless of producer.

**86 sold-out propagation** — Designed (`docs/architecture/02-container-view.md` §4.2, `docs/contracts/02-realtime-channels.md` §3):
1. KDS/admin flips `branch_menu_overrides.is_available` (or `available_count` hits 0).
2. `item.sold_out` outbox event → `menu:{branch}` room (guest badge UI-17) **and** injected into active voice sessions so the agent interrupts with `suggestions[]` (UI-18).

**Payment settlement** — Designed (`docs/adr/ADR-007-payment-abstraction-saqa.md`, `docs/contracts/01-rest-api.md` §5):
1. `POST /g/orders/{id}/pay/init` → `PaymentProvider.createSession` → gateway-hosted checkout URL (no PAN in RMS).
2. Provider webhook → signature verification → row in `webhook_events` for idempotency → `payment.captured` outbox event.
3. Receipt PDF job in `worker` → object storage → emailed receipt + review link; order closes when `sum(captured) ≥ total` (bill splits are N partial `payments` rows).

**Offline replay** — Designed (`docs/adr/ADR-006-offline-first-pwa.md`, `docs/architecture/03-component-views.md` §5):
1. Client mutation → IndexedDB outbox first, optimistic UI, pending-sync badge.
2. On reconnect the outbox replays in order; server dedupes by `Idempotency-Key` and returns the identical response.
3. Concurrently the socket reconnect sends `X-Last-Event-Id` (last `outbox_events.id`); server replays missed events for that client's rooms (7-day window), then resumes live; clients behind 500+ events get `state.resync` and re-fetch a REST snapshot.

**State Management:**
- **Server of record:** PostgreSQL (`docs/data/01-data-model.md` §1); `inventory_movements` and `loyalty_transactions` are ledgers with derived balances; `order_events` / `audit_logs` are append-only.
- **Ephemeral/shared:** Redis 7 — BullMQ queues, `rms:events` stream + consumer groups, `rms:events:dlq`, Socket.IO adapter fan-out, voice FSM + `cart:{sessionId}`, rate-limit buckets (`docs/architecture/02-container-view.md` §3).
- **Client:** TanStack Query for REST + zustand for cart/order + Dexie IndexedDB for menu cache/ticket mirror/outbox (`apps/guest-web/README.md`, `apps/kds-app/README.md`).
- **Precedence rule:** sockets are a delivery mechanism, never a source of truth — every client reconciles via REST snapshot (`docs/adr/ADR-002-websocket-realtime.md`).

## Key Abstractions

- **`outbox_events` + `EventEnvelope<T>`** — the universal integration record: `bigserial id` doubles as the replay cursor; envelope `{ id, type, branch_id, occurred_at, payload }`. Defined in `docs/data/schema.sql` (lines ~530-543) and `packages/shared-types/README.md`; catalog of 31 event types in `docs/contracts/03-event-catalog.md`. Dedupe key `(event_type, aggregate_id, seq)`; consumers also keep `event_id` in Redis TTL 48 h.
- **Module facade (`*.service.ts`)** — each bounded context exposes an application service; modules talk only through facades and the outbox, never cross-module table writes. **Designed, not yet implemented** — `docs/adr/ADR-001-modular-monolith.md`, `services/api/README.md`. CI enforcement (acyclic import graph, no cross-module Prisma models) is designed in `docs/adr/ADR-001-modular-monolith.md` and `services/api/README.md`; no lint config exists.
- **RLS tenancy context** — `SET LOCAL rms.branch_ids = 'uuid,uuid,…'` per request/transaction, policies compare `branch_id = ANY(string_to_array(current_setting('rms.branch_ids', true), ',')::uuid[])`; org-scoped catalog tables compare `org_id = current_setting('rms.org_id', true)::uuid`. **Present in DDL for only 2 tables** (`orders`, `menu_items`) with `-- (repeat pattern for …)` placeholders — `docs/data/schema.sql` lines 563-575. The `tenancy` middleware that issues the `SET LOCAL` is designed only (`packages/db/README.md`, `services/api/README.md`).
- **Effective menu = org catalog ⨝ `branch_menu_overrides`** — availability = `menu_items.is_active` AND override `is_available` AND `available_count > 0`; `branches.menu_version` drives guest PWA `ETag` revalidation (`docs/data/01-data-model.md` §3, `docs/data/schema.sql` lines 29-38).
- **Socket namespace/room contract** — `/guest`, `/staff`, `/kds`, `/admin`; rooms `menu:{branchId}`, `order:{orderId}`, `table:{tableId}`, `branch:{branchId}`, `help:{branchId}`, `approvals:{branchId}`, `kds:{branchId}`, `station:{branchId}:{station}` (`docs/contracts/02-realtime-channels.md` §1).
- **`Idempotency-Key` (mutations) and `X-Last-Event-Id` (streams)** — the two client-supplied cursors that make replay safe (`docs/contracts/01-rest-api.md` conventions; `docs/adr/ADR-006-offline-first-pwa.md`).
- **`channel ∈ {qr, waiter, voice}`** — one order pipeline for all producers; the mechanism that makes voice an attach in P2 rather than a rewrite (`docs/data/01-data-model.md` §3, `docs/adr/ADR-005-voice-provider-adapter.md`).
- **Adapter interfaces** — `STTAdapter` / `LLMAdapter` / `TTSAdapter` (deepgram|whisper-local, OpenAI-compatible, elevenlabs|piper-local) selected per branch via `branches.voice_config` JSONB (`docs/adr/ADR-005-voice-provider-adapter.md`, `docs/data/schema.sql`); `PaymentProvider` with `createSession`, `verifyWebhook`, `refund`, `parseMethod` and `stripe|razorpay|cash` adapters (`docs/adr/ADR-007-payment-abstraction-saqa.md`).
- **Permission keys `{module}.{action}`** — e.g. `orders.void`, `inventory.adjust`, mapped through `roles`/`permissions`/`role_permissions`; a fixed 6-role matrix (waiter, chef, expo, manager, admin, owner) is in `docs/security/01-security-rbac-pci.md` §3.

## Entry Points

**Designed entry points (do not exist as files):**
- `services/api/src/main.ts` — NestJS bootstrap (implied by `services/api/README.md`; no `nest-cli.json` present).
- `services/worker/src/main.ts` — queue/consumer bootstrap (implied by `services/worker/README.md`).
- `services/voice-gateway/src/ws/` — WebSocket server on port `3100` (port evidenced by `infra/nginx/nginx.conf` line 48 and `docker-compose.yml` line 66).
- `apps/*/index.html` + `vite.config.ts` — implied by Vite stack in each app `README.md`; **no `vite.config.*`, `next.config.*`, or `nest-cli.json` exists anywhere**.
- HTTP surfaces: `/g` guest, `/s` staff, `/a` admin, `/i` internal, `/webhooks/*` (`docs/contracts/01-rest-api.md` §1-§5).

**Entry points that actually exist:**
- `docker-compose.yml` — the only runnable artifact; brings up data/infra containers but fails to build `api`/`worker`/`voice-gateway` (missing Dockerfiles).
- `infra/scripts/seed.ts` — a documented no-op: `console.log('TODO: generated by Prisma seed — see packages/db/README.md')`.
- `infra/nginx/nginx.conf` — ingress config, mounted by compose.
- `docs/data/schema.sql` — executed by the Postgres container on first boot (`docker-compose.yml` line 15).

## Error Handling

**Designed:**
- **REST:** RFC 9457 `application/problem+json` for every error, with domain extensions — a sold-out add returns `409` plus `suggestions[]`, `429` carries `Retry-After`, `5xx` carries a support link; guest errors must not leak tenant data (`docs/contracts/01-rest-api.md` §6).
- **Eventing:** at-least-once delivery; consumer failures land in `rms:events:dlq` with Grafana alerting; ordering-sensitive consumers use a per-branch single consumer group, order-insensitive ones retry freely (`docs/contracts/03-event-catalog.md` §3, `services/worker/README.md`).
- **Voice:** a 3-consecutive-failure budget escalates to `ERROR → LISTENING` with an "Ask for a human" action and pinned text input; `IDLE → HANDOFF` notifies floor staff with the table number (`docs/architecture/04-voice-pipeline.md` §2).
- **Realtime:** if a client falls >500 events behind it receives `state.resync` and re-fetches a REST snapshot instead of replaying (`docs/contracts/02-realtime-channels.md` §4).
- **Payments:** webhook idempotency via `webhook_events` prevents double-charge on retry; refund edge cases are per-adapter conformance tests (`docs/adr/ADR-007-payment-abstraction-saqa.md`).
- **Infrastructure:** all compose services use `restart: unless-stopped` and healthchecks on postgres/redis (`docker-compose.yml` lines 16-19, 27-30); the `/voice/` proxy resolves lazily via the embedded Docker resolver so nginx boots without the voice profile (`infra/nginx/nginx.conf` lines 7-8, 45-49).

**Present in code:** none — no handlers, interceptors, exception filters, or DLQ consumer exist. `infra/nginx/nginx.conf` has no `error_page`/`proxy_intercept_errors` fallbacks.

## Cross-Cutting Concerns

**Logging:**
Designed as structured JSON via **pino** with request id + trace id on every line, PII-scrubbed, shipped to Loki; OpenTelemetry spans stitched `PWA → nginx → api → outbox → worker → socket` with `traceparent` propagated inside event payloads (`docs/nfr/01-capacity-nfr.md` §4). Metrics are Prometheus scrape jobs `api:3000`, `worker:3101`, `voice-gateway:3102` — **config present** in `infra/prometheus.yml`; key alerts documented there as comments (`outbox_pending > 100`, `socket_delivery_seconds p99 > 0.45`, `voice_turn_latency p99 > 1.5s`, `dlq length > 0`). No logging code exists.

**Validation:**
Designed two-layer: **class-validator DTOs** on every Nest route, and **zod schemas** for event/JSONB payloads validated inside worker consumers; the contract package is meant to make zod the single definition shared by API, worker, gateway, and apps (`docs/security/01-security-rbac-pci.md` §6, `packages/shared-types/README.md`). Contract tests are specified to assert zod accepts the sample payloads from `docs/contracts/03-event-catalog.md`. All registers/overrides are server-resolved, and the voice agent validates item/modifier IDs server-side rather than trusting the LLM (`docs/architecture/04-voice-pipeline.md` §3.3). No validation code exists.

**Authentication:**
Designed as four distinct mechanisms (`docs/security/01-security-rbac-pci.md` §2):
1. **Staff/Admin:** RS256 JWT carrying `org_id`, `branch_ids[]`, `role_keys[]`, 15-min lifetime with rotating refresh tokens and reuse detection (`refresh_tokens.revoked_at` in `docs/data/schema.sql`); argon2id passwords, 5/min/IP login limit.
2. **Guest:** opaque HMAC-signed, table-scoped session token minted by `POST /g/session` from a `qr_token`, invalidated when the table returns to `available`; no PII in the token.
3. **Service-to-service:** service token (mTLS in cloud, shared secret on-prem) for `voice-gateway`/`worker` → `/i`.
4. **KDS device:** long-lived device token + PIN re-auth, 15-min idle timeout.
Authorization is enforced at three layers: NestJS guards on permission keys, Postgres RLS behind them, and append-only `audit_logs` for every mutation. Socket.IO handshakes are authorized in middleware with server-side room-join validation (`docs/contracts/02-realtime-channels.md` §1). Env vars for all of this are declared in `.env.example` (`JWT_PRIVATE_KEY`, `GUEST_TOKEN_SECRET`, `INTERNAL_SERVICE_TOKEN`); **no auth code exists**.

---
*Architecture analysis: 2026-11-22*
