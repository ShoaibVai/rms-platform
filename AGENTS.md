# AGENTS.md — RMS Platform

Operating guide for humans and AI agents. Read this before changing code.

**Status:** baseline for Phase 1. If an ADR changes, update this file in the same PR.
**Repo root:** `rms-platform/` (the monorepo). All paths below are relative to it.

---

## 1. What this repository is

RMS is a voice-first restaurant management system: QR guest ordering, a voice waiter,
a staff PWA, a kitchen display (KDS), and a multi-branch admin back office.
TypeScript end to end.

**Current state:** Phases 1–4 are in place — pnpm workspace, `@rms/shared-types`
contracts, `@rms/db` Prisma schema + migrations + complete RLS, idempotent seed, CI gates,
`services/api` (auth/RBAC, tenancy, menu, QR/session, ordering, KDS, floor, payments stub,
voice bridge, outbox + Socket.IO from `/i` cart to checkout), `services/worker` (outbox
relay + print/inventory/notify/loyalty/report-rollup/retention/DLQ),
`services/voice-gateway` (WS FSM, STT/LLM/TTS adapters, agent tools via `/i`, no DB
access), `@rms/ui-kit` (design system, API client, typed socket wrapper, Dexie outbox,
connectivity states) and the four PWAs: `guest-web`, `staff-app`, `kds-app`, `admin-web`.
nginx serves all four and a Playwright smoke covers QR → order → KDS, offline replay and
each surface's first screen.

Phase 4 verification: `pnpm build && pnpm test:e2e` (preview servers + real API), or
`STAGING_URL=https://localhost pnpm exec playwright test` against the compose stack.

The worker owns the relay (`OUTBOX_RELAY_IN_API` defaults to `false`); the stream →
Socket.IO bridge stays in `api` per ADR-002. Phase 3 verification:
`pnpm build && pnpm test:integration` (worker flow + live fake-provider voice session),
plus the recorded adapter contract tests in `services/voice-gateway`.

Do not describe a feature as "done" until its verification command in §7 is green.

---

## 2. Source of truth (highest first)

| Priority | Artifact                                                                          | Authority                     |
| -------- | --------------------------------------------------------------------------------- | ----------------------------- |
| 1        | `docs/adr/ADR-00*.md`                                                             | Binding technical decisions   |
| 2        | `docs/contracts/01-rest-api.md`, `02-realtime-channels.md`, `03-event-catalog.md` | Wire contracts                |
| 3        | `docs/data/schema.sql`                                                            | Authoritative DDL             |
| 4        | `docs/security/01-security-rbac-pci.md`                                           | Auth, RBAC, PCI, privacy      |
| 5        | `docs/architecture/*`, `docs/nfr/*`                                               | Runtime shape and SLOs        |
| 6        | workspace `README.md` files                                                       | Intended internal layout      |
| 7        | `AGENTS.md` (this file)                                                           | Working rules and conventions |

**Conflict rule:** if two sources disagree, stop. Record the resolution in an ADR
(or an amendment to the existing ADR), update every affected doc and contract in the
same PR, then implement. Never silently pick one side.

**Traceability:** spec IDs (`CUS-*`, `OPS-*`, `MGT-*`, `TEC-*`, `UI-*`, `SCR-*`) are
cited in code comments and PR descriptions. A change with no traceable requirement
needs an explicit reason in the PR.

`.planning/codebase/*` is generated analysis, not product. Do not edit it by hand.

---

## 3. Repository layout

```text
rms-platform/
├── apps/
│   ├── guest-web/        # QR menu + voice waiter PWA        (SCR-01…07)
│   ├── staff-app/        # waiter PWA                        (OPS-01…08)
│   ├── kds-app/          # kitchen display PWA               (SCR-08/09)
│   └── admin-web/        # management dashboard              (SCR-10…17)
├── services/
│   ├── api/              # NestJS modular monolith            (ADR-001)
│   ├── worker/           # outbox relay + BullMQ consumers    (ADR-003)
│   └── voice-gateway/    # STT → LLM → TTS pipeline            (ADR-005)
├── packages/
│   ├── shared-types/     # REST/event/WS contracts + zod       (@rms/shared-types)
│   ├── db/               # Prisma schema, migrations, seed     (@rms/db)
│   └── ui-kit/           # shared React, Socket.IO client      (@rms/ui-kit)
├── infra/
│   ├── nginx/nginx.conf  # TLS, static PWAs, /g /s /a /i, WS upgrade
│   ├── prometheus.yml
│   ├── postgres/         # roles/bootstrap
│   └── scripts/seed.ts   # demo fixture entry point
├── docs/                 # specification (see §2)
├── tests/                # contract | integration | e2e | security | chaos
├── docker-compose.yml
└── .env.example
```

Runtime shape:

```text
PWAs ──HTTPS──> nginx ──> api (REST + Socket.IO) ──> PostgreSQL
                            │  same tx
                            └─> outbox_events ──> worker ──> Redis Streams rms:events
                                                              ├─> socket emitter
                                                              ├─> printers / notify / inventory / loyalty
voice-gateway ──service token──> api /i          (never touches the database)
```

| Process         | Port                      | Exposure                             |
| --------------- | ------------------------- | ------------------------------------ |
| `api`           | 3000                      | via nginx only                       |
| `voice-gateway` | 3100 (WS), 3102 (metrics) | via nginx only                       |
| `worker`        | 3101 (metrics)            | internal                             |
| nginx           | 80 / 443                  | public                               |
| PostgreSQL      | 5432                      | internal (dev override publishes it) |
| Redis           | 6379                      | internal (dev override publishes it) |

---

## 4. Stack (baseline majors; pin exact versions and commit the lockfile)

| Area            | Choice                                     | Constraint                                                         |
| --------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| Runtime         | Node.js 22 LTS                             | one version via `.nvmrc`                                           |
| Package manager | pnpm 11 workspaces                         | one lockfile; no npm/yarn mixing                                   |
| Language        | TypeScript 5.x, `strict`                   | no `any` in exported contracts                                     |
| API             | NestJS 10 modular monolith                 | ADR-001                                                            |
| ORM             | Prisma 6                                   | `schema.prisma` mirrors `schema.sql` 1:1                           |
| Database        | PostgreSQL 16                              | RLS required (ADR-004)                                             |
| Cache / bus     | Redis 7                                    | streams, BullMQ, socket adapter, FSM                               |
| Realtime        | Socket.IO 4 + `@socket.io/redis-adapter`   | ADR-002                                                            |
| Queues          | BullMQ 5 + Redis Streams                   | streams for domain events (ADR-003); BullMQ reserved for long jobs |
| Contracts       | zod 3 + TS types                           | single definition in `@rms/shared-types`                           |
| Frontend        | React 18 + Vite 5 + Tailwind 3 + Workbox 7 | PWA (ADR-006)                                                      |
| Client state    | TanStack Query + zustand + Dexie           | no Redux                                                           |
| Admin extras    | TanStack Router/Table + Recharts           | desktop-first                                                      |
| Tests           | Vitest 2 everywhere; Playwright for E2E    | do not add Jest                                                    |
| Logging         | pino 9 + OpenTelemetry                     | no `console.*` in services                                         |
| Hashing         | argon2id                                   | staff passwords only                                               |

**Do not add:** a second ORM, a second test runner, a second realtime transport,
a second state library, GraphQL, Kafka, or a microservice split. Those are rejected
in the ADRs.

### 4.1 Project skills — load before coding in these areas

Skills are vendored in `.agents/skills/` and pinned by `skills-lock.json`. Install or
refresh with `npx skills add <owner/repo@skill> -a opencode -y`; never edit the vendored
files by hand. Load the matching `SKILL.md` before starting work — they are inputs, not
optional reading.

| Skill                       | Load when                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------- |
| `nestjs-best-practices`     | any `services/api` module, DI provider, guard, interceptor, gateway, testing module |
| `prisma-client-api`         | Prisma queries, transactions, relations, selects, nested writes                     |
| `typescript-best-practices` | types/contracts, generics, narrowing, module boundaries                             |
| `vitest`                    | unit, contract and integration tests; mocks, fixtures, fake timers                  |
| `security-best-practices`   | auth, RBAC, tokens, input validation, webhooks, rate limits, secrets                |
| `playwright-core`           | browser E2E (Phase 4, seeded staging only)                                          |

Rules:

- **Precedence**: this file and `docs/` (§2) outrank a skill. If a skill contradicts an
  ADR or a wire contract, follow the ADR and record the delta in the PR.
- **No dependency by suggestion**: a skill recommending a package does not authorise it.
  The "Do not add" list above and §9.7 still apply.
- **No secrets, no card data**: skills must never be used as an excuse to log tokens,
  PANs or raw audio.

---

## 5. Binding architecture rules

### A. Modular monolith — ADR-001

- One deployable `api`. `services/api/src/<context>/` is one bounded context per
  directory (`auth`, `tenancy`, `menu`, `qr`, `ordering`, `kds`, `floor`,
  `reservations`, `inventory`, `recipes`, `procurement`, `crm`, `staffing`,
  `payments`, `reports`, `audit`, `voice`, `events`, `internal`).
- A module owns its tables. Cross-module access is only through an exported
  `*.service.ts` facade or through the outbox. **Never** `prisma.<otherModuleModel>`.
- No cross-module table writes and no shared repositories.
- Every data-owning module exposes a `*.service.ts` facade — this is the future
  service boundary, so keep it honest.
- Only `events/` writes `outbox_events` and only `events/` owns Socket.IO gateways.
  Domain modules call the outbox writer inside their own transaction.
- Request path: `controller → guard (JWT/RBAC + branch scope) → service (tx: domain + outbox) → Prisma`.
  No business logic in controllers.
- Module import graph must stay acyclic. CI fails on a cycle or a cross-module
  Prisma model import.
- `reports` may use the read replica; never write there.

### B. Tenancy and RLS — ADR-004

- Catalog tables (`menu_*`, `ingredients`, `suppliers`, `guests`, `staff_users`) carry
  `org_id`. Operational tables (`orders`, `restaurant_tables`, `shifts`,
  `branch_inventory`, `voice_sessions`, …) carry `branch_id`.
- **Every** tenant table has RLS enabled and at least one policy. A table with
  `branch_id` or `org_id` and no RLS fails CI.
- The runtime DB role is **not** a superuser, **not** the table owner, and has no
  `BYPASSRLS`. Migrations run as a separate owner role.
- Each request/transaction sets `SET LOCAL rms.org_id` and `SET LOCAL rms.branch_ids`
  from verified token claims — never from a request body or query string.
- Policies use safe helpers (`rms_current_org_id()`, `rms_current_branch_ids()`),
  deny by default, and tolerate an unset setting.
- The effective menu is `menu_items ⨝ branch_menu_overrides`; never copy the catalog
  per branch.
- Guest menu reads go through a `SECURITY DEFINER` function exposing only the active
  branch's in-stock menu.
- Branch switching in admin is a re-scoped token, not a re-login.

### C. Transactional outbox — ADR-003

- The domain write and its `outbox_events` row commit in the **same transaction**.
- Validate the event payload with its zod schema before insert.
- `worker` relays pending rows (200 ms poll; `LISTEN/NOTIFY` fast path under load)
  to Redis Stream `rms:events`, using `outbox_events.id` as the stream id, then marks
  `published_at`.
- Delivery is at-least-once. Consumers dedupe by event id (Redis, 48 h TTL) and are
  idempotent. Ordering matters per branch/consumer group.
- Failures go to `rms:events:dlq` with an alert. No silent drops.
- Published rows are pruned after 7 days; that window is the offline replay window.
- Names are `{aggregate}.{action}`, past tense, snake_case. A breaking payload change
  gets a new `_v2` type and both versions are supported for one release.

### D. Realtime — ADR-002

- One Socket.IO server inside `api`, Redis adapter, namespaces `/guest`, `/staff`,
  `/kds`, `/admin`. Rooms are per branch / order / station.
- Room joins are authorized in Socket.IO middleware. A waiter token cannot join a
  branch it is not assigned to.
- Every push uses exactly:
  `{ id, type, branch_id, occurred_at, payload }` where `id` is `outbox_events.id`.
- Reconnect sends `X-Last-Event-Id`; the server replays missed events for the
  client's rooms, then resumes live. Beyond the window, the client takes a snapshot.
- Domain modules never emit sockets directly.
- Commit → socket delivery p99 < 300 ms; metric `socket_delivery_seconds`.
- The client wrapper lives in `@rms/ui-kit`; app code must not touch the protocol.

### E. Offline-first PWAs — ADR-006

- All four apps are PWAs. Workbox precaches the shell; IndexedDB mirrors menu, floor,
  and open tickets; Dexie holds the mutation outbox.
- Write path: local outbox → optimistic UI with a pending count → replay in order on
  reconnect. The server is always the source of truth.
- Every mutating guest/staff endpoint accepts `Idempotency-Key`, stores it for 24 h,
  and returns an identical response on replay.
- Conflict policy: order submit is server-authoritative (`409` + `suggestions[]`);
  voids are last-write-wins with post-sync manager approval; KDS bumps are idempotent.
- Never hide offline state. UI-26/UI-43 behavior is part of the contract.

### F. Voice pipeline — ADR-005

- `voice-gateway` is a separate process. It has **no database access**; it calls
  `api /i` with the service token.
- Three narrow interfaces: `STTAdapter`, `LLMAdapter`, `TTSAdapter`. Provider choice
  comes from `branches.voice_config`; never branch on vendor at a call site.
- The agent is stateless across turns except for the Redis session FSM and the
  **server-side cart**. The LLM never holds order state; it calls tools.
- Guardrails: ≤ 4 tool calls per turn, 12 s turn timeout, server-side ID resolution,
  three consecutive failures → human handoff.
- Raw audio is never persisted. Transcripts follow the branch retention policy
  (default 30 days).
- Latency budget: perceived first audio ≤ 1.3 s; final response ≤ 1.5 s.

### G. Payments — ADR-007

- **No cardholder data ever enters RMS.** Gateway-hosted checkout only. SAQ-A scope.
- `PaymentProvider` interface (`createSession`, `verifyWebhook`, `refund`,
  `parseMethod`) with `stripe`, `razorpay`, and `cash` adapters. A new market is a
  new adapter, not a new endpoint.
- Webhooks are the settlement source of truth: verify the signature, insert into
  `webhook_events` first (idempotency), then emit `payment.captured`. The UI closes
  from the event, not from the redirect.
- Split bill = N partial `payments` rows. The order closes when
  `sum(captured) ≥ total`.
- Cash is a first-class provider tied to shift reconciliation.
- Money is a decimal string on the wire; never a float.

### H. Security — TEC-09

- Staff/admin: RS256 JWT, 15 min, claims `org_id`, `branch_ids`, `role_keys`; refresh
  token rotation with reuse detection. Guest: opaque HMAC token, table-scoped, invalid
  when the table returns to `available`. Internal: service token.
- RBAC permission keys are `{module}.{action}`. Enforce at the guard, again at RLS,
  and record every mutation in the append-only `audit_logs`.
- Validate every input (`class-validator` at the REST edge, zod for JSONB/events).
  Parameterized SQL only. No raw string interpolation.
- Rate limits: `/g/*` 60 req/min/session; one concurrent voice stream per session;
  login and OTP stricter. `429` always carries `Retry-After`.
- Never log PANs, `authorization`, or raw webhook card metadata. PII is scrubbed at
  the logger. `.env` is never committed; cloud uses a secret manager.
- Support GDPR-style guest export and delete; keep anonymized order rows.

---

## 6. Coding conventions

### Naming

- Files and directories: kebab-case. NestJS suffixes: `*.module.ts`, `*.controller.ts`,
  `*.service.ts`, `*.guard.ts`, `*.gateway.ts`, `*.adapter.ts`.
- Module directories are singular (`ordering`, not `orders`).
- Packages: `@rms/shared-types`, `@rms/db`, `@rms/ui-kit`.
- TypeScript internals: `camelCase`. Database columns and all wire JSON: `snake_case`.
  Map once at the boundary (Prisma `@map`, DTO serializers). Do not leak both styles.
- Events: `order.item_voided`. Permissions: `orders.void`. Env: `SCREAMING_SNAKE_CASE`.
- Tests: `*.spec.ts` co-located; cross-workspace suites under `tests/<kind>/`.
- Indexes: `idx_{table}_{purpose}`. Constraints: `fk_{table}_{target}` when named.

### Types, money, time, IDs

- `strict: true`, `noUncheckedIndexedAccess: true`. `unknown` + zod instead of `any`.
- Money: decimal **string** at REST/WS/event boundaries (`"1120.00"`),
  `Prisma.Decimal` internally. Never `number`, never floating-point math.
- Time: ISO 8601 UTC strings on the wire; `timestamptz` in the DB; never local time.
- IDs: UUID strings. `outbox_events.id` is a `bigint` cursor exposed as a number.
  `order_no` is a human-readable per-branch daily sequence, not a primary key.
- i18n text is JSONB `{ "en": "...", "bn": "..." }`; never a bare string.

### Validation and errors

- REST: `class-validator` DTOs. Shared zod schemas are the client/contract mirror and
  a parity test keeps them aligned.
- Errors are RFC 9457 `application/problem+json` with `type`, `title`, `status`,
  `detail`, plus extensions. Sold-out = `409` + `suggestions[]`. Guest errors never
  leak another branch. `5xx` carries a support link.
- All mutating endpoints accept and honor `Idempotency-Key`.
- Throw typed domain errors; no raw strings.

### Logging and observability

- pino JSON only in `api`, `worker`, `voice-gateway`. No `console.*`.
- Every line carries `requestId` and `traceId`. Propagate `traceparent` through
  outbox payloads. Redact `authorization`, cookies, and card metadata.
- Emit the documented Prometheus metrics (`socket_delivery_seconds`, outbox pending,
  queue depth, voice funnel counters).

### Database and migrations

- `docs/data/schema.sql` is the DDL source of truth; `packages/db/schema.prisma`
  mirrors it 1:1. Change both in the same PR.
- Migrations are expand-contract only (add → dual-write → backfill → drop). Never
  destructive in a release. Never edit an applied migration; add a new one.
- A new tenant table requires an RLS policy in the same migration.
- RLS policies and `SECURITY DEFINER` functions live in SQL migrations — Prisma cannot
  express them.
- Order line snapshots (`name_snapshot`, `unit_price_snapshot`, modifier names) are
  immutable. Ledgers (`inventory_movements`, `loyalty_transactions`, `order_events`,
  `audit_logs`) are append-only.

### Tests

- Vitest for unit, contract, and integration. Playwright for E2E, staging only.
- Contract tests must parse every sample payload in the event catalog (31 events).
- Security tests: the full role × endpoint matrix (100% of pairs), cross-branch IDOR,
  stale guest-token replay, outbox poisoning.
- Integration tests use real Postgres + Redis from compose. Do not mock RLS, the
  outbox, or Prisma.
- For event-driven effects, `await waitForEvent(...)`; never `sleep(500)`.
- Assert the **second** delivery for idempotency, not only the first.
- Provider adapters are tested with recorded fixtures/fakes. Never call a paid
  provider from a test.

### Comments, docs, commits

- Comments explain **why** and cite the governing spec/ADR ID.
- Contract changes: update `docs/contracts/*` and `packages/shared-types` before the
  implementation.
- Conventional Commits with a scope: `feat(api/ordering): ...`,
  `fix(db/rls): ...`, `docs(adr): ...`. Small PRs; no drive-by refactors.

---

## 7. Verification commands

```bash
# Bootstrap
pnpm install
docker compose up -d postgres redis

# Database
pnpm db:generate        # prisma generate
pnpm db:migrate         # apply migrations as the owner role
pnpm db:seed            # idempotent demo fixture (branch-1, branch-2)
pnpm db:lint-rls        # fails if a tenant table lacks RLS
pnpm db:parity:local    # disposable DBs: schema.sql vs prisma migrations (no env needed)
pnpm db:parity          # same diff against PARITY_SQL_URL / PARITY_PRISMA_URL (CI)

# Quality
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test               # unit
pnpm test:contract      # shared-types vs docs/contracts samples
pnpm test:security      # role × endpoint matrix (Phase 2+)
pnpm test:integration   # real Postgres + Redis
pnpm test:e2e           # Playwright: builds apps, starts API + previews (E2E_API_PORT=3110)
pnpm test:e2e:install   # one-off Chromium download for the E2E runner
pnpm build
pnpm verify             # lint + format + typecheck + test + contract + build

# Scoped
pnpm --filter @rms/api test
pnpm --filter @rms/worker test
pnpm --filter @rms/voice-gateway test
pnpm test:contract

# Stack profiles
docker compose up -d
docker compose --profile voice up -d
docker compose --profile observability up -d

# Phase 2+ health probes
curl -fsS http://localhost:3000/health
```

**Rules**

- A task is complete only when its relevant commands are green.
- `pnpm verify` must pass before merge.
- Integration tests require `postgres` + `redis`; E2E never runs against production.
- If a command does not exist yet, create it as part of the milestone that needs it.

---

## 8. Delivery roadmap and gates

| Phase                 | Scope                                                                                                                                                                          | Exit gate                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| **1 — Foundation**    | Workspace, toolchain, `@rms/shared-types`, `@rms/db`, migrations + roles + RLS, seed, CI                                                                                       | Fresh clone installs, migrates, seeds twice, and passes `pnpm verify`, `db:lint-rls`, `db:parity`                                   |
| **2 — API core**      | `services/api`: auth/RBAC, tenancy middleware, menu, QR/session, ordering, KDS, floor, payments stub, `events/` outbox + Socket.IO, `/i` surface, Dockerfile                   | QR session → menu → order → outbox → socket ticket works end to end; authz matrix, RLS isolation, idempotency, contract tests green |
| **3 — Async + voice** | `services/worker`: relay, socket emitter, print, inventory, notify, loyalty, reports, retention, DLQ. `services/voice-gateway`: adapters, FSM, agent/tools via `/i`, analytics | Outbox → stream → socket E2E, replay and DLQ proven; voice pipeline passes recorded adapter contract tests with no DB access        |
| **4 — Surfaces**      | `packages/ui-kit`; `guest-web`, `staff-app`, `kds-app`, `admin-web`; offline outbox; nginx wiring                                                                              | Playwright smoke: QR → order → KDS < 500 ms; offline replay works; all four apps served through nginx                               |

Out of scope for these phases: loyalty/reputation/AI-insight P2 modules beyond what the
schema already models.

**Status at HEAD:** phases 1–4 implemented. Phase 4 gate is exercised by
`pnpm test:e2e` (guest order → KDS push, guest offline replay, KDS offline bump, all four
apps rendering). The full nginx topology can be checked with
`infra/scripts/gen-dev-certs.sh && docker compose up -d && STAGING_URL=https://localhost pnpm exec playwright test`.
Admin depth is intentionally a slice (branches, menu overrides, publish, QR sheet); the
remaining SCR-10…17 screens are additive, not blockers.

---

## 9. Agent working agreement

1. Read §2 sources relevant to the task before editing. Load the ADR that governs it and
   the matching skill from §4.1.
2. Work one milestone at a time. Do not start the next milestone until the current
   gate is green.
3. **Stop on red.** Report the failure, propose a fix, wait for approval. Do not
   auto-fix across scope.
4. Contract-first: update `docs/contracts/*` and `@rms/shared-types` before code.
5. Schema changes ship together: `schema.sql` + `schema.prisma` + migration + parity.
6. Never edit an applied migration. Never commit secrets. Never put card data or raw
   audio anywhere.
7. No drive-by refactors, no new dependencies without a stated reason, no `any` in
   exported types.
8. Keep the diff reviewable. One concern per PR.

**Definition of done**

- [ ] Requirement / spec ID is referenced.
- [ ] Contract updated (REST / event / WS) if the wire changed.
- [ ] Unit tests + contract/integration test (and idempotency replay where mutating).
- [ ] Migration + RLS policy if tenant data changed.
- [ ] Outbox event written in the same transaction if another module must react.
- [ ] No new cross-module import or table write.
- [ ] `pnpm verify` green; relevant scoped suites green.
