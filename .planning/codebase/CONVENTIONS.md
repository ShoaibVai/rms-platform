# Coding Conventions

**Analysis Date:** 2026-11-22

> **Evidence status for this whole document.** This repository is an architecture-and-scaffold baseline, not an implementation. A full recursive listing finds **29 `.md` files, 2 `.ts` stub files, 1 `.sql` file, 3 `.yml` files, 2 `.conf` files and 2 `.example` files** — and nothing else. There is **no root or workspace `package.json`**, no `tsconfig*.json`, no `.eslintrc*` / `eslint.config.*`, no `.prettierrc*` / `biome.json` / `.editorconfig`, no CI workflow directory, and no application source (`apps/*/`, `services/*/`, `packages/*/` contain only `README.md`, plus an empty `packages/shared-types/src/`). Consequently **no TypeScript coding convention has ever been observed in this repo**. Everything below is labelled either **Observed** (visible in a committed file, mostly prose/DDL/config) or **Declared in docs, not yet enforced**. Nothing is inferred from a source file that does not exist.

## Naming Patterns

**Files:**
- **Observed:** infrastructure/config files are lowercase with hyphens or bare names — `docker-compose.yml`, `.env.example`, `infra/prometheus.yml`, `infra/nginx/nginx.conf`.
- **Observed:** documentation uses a zero-padded numeric prefix per section — `docs/architecture/03-component-views.md`, `docs/contracts/01-rest-api.md`, `docs/adr/ADR-001-modular-monolith.md`, `docs/data/01-data-model.md`.
- **Declared in docs, not yet enforced:** NestJS modules are **singular, lowercase, no suffix** directories under `services/api/src/` — `auth/`, `tenancy/`, `menu/`, `ordering/`, `kds/`, `events/`, `internal/` (`services/api/README.md` lines 6–24). Data-owning modules expose a `*.service.ts` facade (`docs/architecture/03-component-views.md` line 5).
- **Declared in docs, not yet enforced:** worker queue/consumer names are lowercase-hyphen: `outbox-relay`, `socket-emitter`, `kot-print`, `inventory-deduct`, `report-build` (`services/worker/README.md` lines 5–14).
- **Declared in docs, not yet enforced:** Prisma layer is `packages/db/schema.prisma`, migrations expand-contract only (`packages/db/README.md`).
- **Observed (stub only):** the seed entry point is `infra/scripts/seed.ts`; the file header comment states the path and run command (`infra/scripts/seed.ts` lines 1–8).

**Functions:**
- **Not detected.** No function definitions exist anywhere in the repo (the only executable statement in the tree is `console.log('TODO: ...')` in `infra/scripts/seed.ts`).
- **Declared in docs, not yet enforced:** provider abstractions use a **PascalCase noun + `Adapter` suffix** — `STTAdapter`, `TTSAdapter`, `LLMAdapter` (`docs/architecture/04-voice-pipeline.md` line 96; `services/voice-gateway/README.md` lines 9–12).
- **Declared in docs, not yet enforced:** internal HTTP surface for machine callers is prefixed `/i` (`docs/contracts/01-rest-api.md` lines 3–7, `services/api/README.md` line 24).

**Variables:**
- **Observed (DDL):** database columns are `snake_case` throughout `docs/data/schema.sql` — e.g. `branch_id`, `order_no`, `allergy_callout`, `unit_price_snapshot`, `created_at` (`docs/data/schema.sql` lines 326–368). The file header states the rule explicitly: "Conventions: snake_case, UUID v7 PKs, money NUMERIC(12,2), i18n JSONB" (`docs/data/schema.sql` line 3).
- **Declared in docs, not yet enforced:** the TypeScript contract layer deliberately keeps **snake_case field names** to match the wire format and DB — `branch_id`, `occurred_at`, `order_id`, `menu_item_id`, `allergy_flags` inside TS interfaces (`packages/shared-types/README.md` lines 20–39; `docs/contracts/03-event-catalog.md` line 21).
- **Declared in docs, not yet enforced:** event/queue identifiers are `snake_case` or `kebab-case` per surface: Redis stream `rms:events`, DLQ `rms:events:dlq` (`services/worker/README.md` line 16), room names `kds:{branchId}`, `station:{branchId}:{station}`, `menu:{branchId}` (`docs/contracts/02-realtime-channels.md`).
- **Observed (env):** environment variables are `SCREAMING_SNAKE_CASE` — `DATABASE_URL`, `INTERNAL_SERVICE_TOKEN`, `PRINTER_ENDPOINTS`, `LOG_LEVEL` (`.env.example`; `docker-compose.yml` lines 30–44).

**Types:**
- **Declared in docs, not yet enforced:** interfaces are **PascalCase** with a descriptive suffix — `EventEnvelope<T>` (generic envelope), `OrderPlacedPayload` (event payload), `{Domain}{Event}Payload` naming pattern (`packages/shared-types/README.md` lines 20–39).
- **Declared in docs, not yet enforced:** event type strings are a `const` tuple `EVENT_TYPES` narrowed with `(typeof EVENT_TYPES)[number]`, format **`{aggregate}.{action}` in past tense, snake_case**, with `_v2` suffix for breaking payload changes (`docs/contracts/03-event-catalog.md` lines 20–22; `packages/shared-types/README.md` lines 7–18).
- **Declared in docs, not yet enforced:** zod schemas are expected to mirror the TS interfaces ("TypeScript types + zod schemas for REST DTOs, event payloads … one definition, no drift", `packages/shared-types/README.md` line 3). No `.ts` schema file exists.
- **Observed (DDL):** enum-like columns are `text` + `CHECK (... IN (...))`, not Postgres enums — `orders.status`, `orders.channel`, `order_items.status` (`docs/data/schema.sql` lines 333–335, 360–361).
- **Observed (DDL):** constraint naming — indexes use `idx_{table}_{purpose}` (`idx_orders_branch_status`, `idx_order_items_routing`, `idx_outbox_pending`), one FK is named `fk_loyalty_tx_order`; most FKs are inline and unnamed (`docs/data/schema.sql` lines 349–350, 369, 543, 393).

## Code Style

**Formatting:**
- **Not detected.** No `.prettierrc*`, `biome.json`, `.editorconfig`, or formatter script exists anywhere (glob for all of these returned zero files), and there is no `package.json` to hold a `format` script.
- **Observed (incidental, not a stated rule):** SQL uses 4-space indentation and aligned column names/types (`docs/data/schema.sql` lines 14–41); YAML uses 2-space indentation (`docker-compose.yml`); the `seed.ts` stub uses 2-space comment continuation.
- **Prescription:** establish a formatter before the first source commit — Prettier (or Biome) with a committed config plus a `format:check` script, since 16 NestJS modules, 4 React apps and 2 satellite services will otherwise diverge immediately.

**Linting:**
- **Not detected.** No ESLint/Biome config, no `lint` script, no CI definition file (no `.github/`, no `Jenkinsfile`, no `azure-pipelines.yml`).
- **Declared in docs, not yet enforced — architecture lint (non-style):**
  - Module import graph must be **acyclic**, and no Prisma `Schema`/model may be imported across module boundaries (`services/api/README.md` line 31; `docs/adr/ADR-001-modular-monolith.md` line 18).
  - Every new table carrying `branch_id` must have an RLS policy or CI fails (`docs/adr/ADR-004-shared-schema-tenancy.md` line 18).
  - Security CI gates: SAST (Semgrep) + dependency scan on PR, nightly DAST (ZAP), weekly `npm audit`/Trivy failing on high (`docs/security/01-security-rbac-pci.md` lines 88, 93–94).
- **Prescription:** add `eslint.config.js` (flat config) with `typescript-eslint` type-aware rules, `import/no-cycle`, and a custom rule (or `dependency-cruiser`) encoding the cross-module-import ban.

## Import Organization

**Order:**
- **Not detected.** No import statements exist in the repository.
- **Declared in docs, not yet enforced:** there is a single shared contract package that **every** runtime consumes — "Imported by api, worker, voice-gateway, and all apps — one definition, no drift" (`packages/shared-types/README.md` line 3). Workspace layout implies grouping: Node builtins → external packages → `@rms/*` workspace packages → relative imports.
- **Declared in docs, not yet enforced:** the api layering is strict **Controller → guard (JWT/RBAC + branch scope) → service (transaction: domain tables + outbox) → repository (Prisma) → UoW commit** (`docs/architecture/03-component-views.md` line 43; `services/api/README.md` line 28). Cross-module effects are asynchronous via events only.

**Path Aliases:**
- **Not detected.** No `tsconfig*.json` exists, so no `paths` mapping, no `baseUrl`, no `strict` setting, and no module-resolution choice is committed anywhere in the tree.
- **Declared in docs, not yet enforced:** logical package names are `shared-types`, `db`, `ui-kit` (`README.md` lines 46–49), referenced in prose as `packages/shared-types`, `packages/db`, `packages/ui-kit`; a pnpm/npm workspace alias such as `@rms/shared-types` would be required to make those importable.
- **Prescription:** commit a root `tsconfig.base.json` with `"strict": true`, `"noUncheckedIndexedAccess": true`, `"moduleResolution": "bundler"` (apps/Vite) vs `"node16"` (NestJS services), plus `paths` for `@rms/shared-types`, `@rms/db`, `@rms/ui-kit`, and per-workspace `tsconfig.json` extending it via project references.

## Error Handling

**Patterns:**
- **Declared in docs, not yet enforced — REST:** errors are **RFC 9457 `application/problem+json`**, not a custom envelope: required `type` (absolute URI `https://rms.example/errors/{slug}`), `title`, `status`, `detail`, plus extension members such as `suggestions[]` (`docs/contracts/01-rest-api.md` §6, lines 114–122).
- **Declared in docs, not yet enforced — status semantics:** `409` + `suggestions[]` for a sold-out item, `429` always carries `Retry-After`, guest-facing errors must not leak branch/tenant data beyond the active branch, `5xx` carries a support link (`docs/contracts/01-rest-api.md` lines 31, 122).
- **Declared in docs, not yet enforced — idempotency as an error-avoidance rule:** every mutating guest/staff endpoint accepts `Idempotency-Key` (stored 24 h; a replay returns an identical response) (`docs/contracts/01-rest-api.md` line 9; `docs/adr/ADR-006-offline-first-pwa.md` line 21). Provider webhooks are deduplicated in `webhook_events` (`docs/data/schema.sql` line 448).
- **Declared in docs, not yet enforced — validation:** `class-validator` DTOs on every route; JSONB payloads schema-checked with zod inside worker consumers (`docs/security/01-security-rbac-pci.md` line 82).
- **Declared in docs, not yet enforced — async failure:** at-least-once delivery, consumers dedupe by event id (Redis, TTL 48 h); exhausted retries go to `rms:events:dlq` with a Grafana alert (`services/worker/README.md` line 16; `docs/adr/ADR-003-outbox-eventing.md` line 13).
- **Declared in docs, not yet enforced — conversational failure:** the voice FSM has an explicit `ERROR` state; three consecutive STT/LLM failures trigger the "Ask for a human" handoff and pin the text fallback (`docs/architecture/04-voice-pipeline.md` "Rules"; `docs/architecture/04-voice-pipeline.md` state diagram).
- **Observed:** the only error-handling code in the tree is the absence of it — `infra/scripts/seed.ts` is a `TODO` stub with no try/catch.

## Logging

**Framework:**
- **Declared in docs, not yet enforced:** **pino** (structured JSON) is the named logger (`docs/nfr/01-capacity-nfr.md` line 56; `docs/security/01-security-rbac-pci.md` line 69). It is not installed — there is no `package.json`.
- **Declared in docs, not yet enforced:** tracing via **OpenTelemetry**, with `traceparent` propagated through event payloads across `PWA → nginx → api → outbox → worker → socket` (`docs/nfr/01-capacity-nfr.md` line 54).

**Patterns:**
- **Declared in docs, not yet enforced:** every log line carries a **request id and trace id**; logs ship to **Loki** (`docs/nfr/01-capacity-nfr.md` line 56).
- **Declared in docs, not yet enforced:** **PII scrubbing** at the logger — `authorization` headers/bodies scrubbed by nginx and pino, webhook payloads stripped of card metadata before insert, no PAN in logs (`docs/security/01-security-rbac-pci.md` line 69).
- **Observed:** log verbosity is env-driven (`LOG_LEVEL=info` in `.env.example`), and the OTEL endpoint is empty-by-default (`OTEL_EXPORTER_OTLP_ENDPOINT=`) — both declared config, no consumer code.
- **Observed:** the seed stub uses bare `console.log` (`infra/scripts/seed.ts` line 8) — acceptable for a CLI seed, but it is the only logging call site in the repo and must not be treated as the application convention.
- **Prescription:** never log `console.*` in `api`/`worker`/`voice-gateway`; inject a pino child logger per request with `requestId`/`traceId`, and add a lint rule (`no-console`) scoped to those workspaces.

## Comments

**When to Comment:**
- **Observed:** inline comments explain **why** and cite the governing spec/ADR id — `-- 86-ing`, `-- human-readable, per-branch daily sequence`, `-- CUS-08 → printed on KOT (UI-23)`, `-- append-only ledger` (`docs/data/schema.sql` lines 27, 35, 242, 314, 332, 342, 379, 395, 448, 501, 545).
- **Observed:** every file's opening block states purpose, contents and (for scripts) the run command — `infra/scripts/seed.ts` lines 1–7; `services/api/README.md` line 1 names its governing ADR (`ADR-001`); each ADR opens with `**Status**` and `**Date**` (`docs/adr/ADR-003-outbox-eventing.md` line 3).
- **Declared in docs, not yet enforced:** spec feature IDs (`CUS-*`, `OPS-*`, `MGT-*`, `TEC-*`, `UI-*`, `SCR-*`) are cited "throughout so every architectural element traces back to a requirement" (`README.md` line 5). This is the strongest stated comment convention in the repo and should be carried into source comments.
- **Declared in docs, not yet enforced:** snapshot/freeze rationale is documented where non-obvious — "order items copy … at order time — menus can change freely, historical tickets/reports never shift" (`docs/data/01-data-model.md` line 8).

**JSDoc/TSDoc:**
- **Not detected.** No `/** */` blocks exist anywhere, and no source file exists to hold them.
- **Prescription:** require TSDoc on exported functions of `packages/shared-types` (contracts are the public API) and on every `*Adapter` interface; do not require it on private NestJS providers.

## Function Design

**Size:**
- **Not detected.** No functions exist, and no doc states a line-count or complexity limit.
- **Declared in docs, not yet enforced (bounded-work rules, not size rules):** the voice agent is capped at **≤ 4 tool calls per turn** and a **12 s** turn timeout (`services/voice-gateway/README.md` line 14); perceived first-audio budget **≤ 1.3 s** (`docs/nfr/01-capacity-nfr.md` line 8). The outbox relay polls at **200 ms** (`docs/adr/ADR-003-outbox-eventing.md` line 12).

**Parameters:**
- **Not detected.** No signatures exist.
- **Declared in docs, not yet enforced:** boundary input is always a validated object, never positional scalars — `class-validator` DTO classes at the REST edge and zod object schemas at the worker/event edge (`docs/security/01-security-rbac-pci.md` line 82).
- **Declared in docs, not yet enforced:** services receive the **branch scope from the request context/JWT**, not as an ad-hoc argument ("Branch switching … = re-scoped token, not a re-login", `docs/architecture/03-component-views.md` line 93).

**Return Values:**
- **Not detected** in code.
- **Declared in docs, not yet enforced:** REST payloads are JSON only, **money is a decimal string** (never a float) — `"total": "1120.00"` (`docs/contracts/01-rest-api.md` lines 9, 31), matching `NUMERIC(12,2)` (`docs/data/schema.sql` line 340).
- **Declared in docs, not yet enforced:** create endpoints return the resource **plus a replay cursor** — `{ "order": {...}, "order_events_cursor": 481500 }` (`docs/contracts/01-rest-api.md` line 31).
- **Declared in docs, not yet enforced:** all pushes/streams return one envelope type, `EventEnvelope<T>` with `id`, `type`, `branch_id`, `occurred_at`, `payload` (`packages/shared-types/README.md` lines 20–26; `docs/contracts/02-realtime-channels.md` §2).
- **Declared in docs, not yet enforced:** pagination returns cursor-based pages via `?cursor=&limit=` (`docs/contracts/01-rest-api.md` line 9).

## Module Design

**Exports:**
- **Declared in docs, not yet enforced — modular monolith boundaries:** 16 bounded-context modules own their data and expose a `*.service.ts` facade; modules communicate **only** through application services and the outbox — **no cross-module DB writes**, no shared repositories (`docs/architecture/03-component-views.md` lines 5, 43; `docs/adr/ADR-001-modular-monolith.md` line 12).
- **Declared in docs, not yet enforced — single realtime owner:** `events/` owns **all** Socket.IO namespaces; other modules must never emit sockets directly (`services/api/README.md` line 30).
- **Declared in docs, not yet enforced — transactional invariant:** every mutation writes its `outbox_events` row **in the same transaction** (`services/api/README.md` line 29; `docs/data/01-data-model.md` line 9).
- **Declared in docs, not yet enforced — contract ownership:** `packages/shared-types` is the single source of truth for REST DTOs, event payloads and WS messages; `packages/db` mirrors `docs/data/schema.sql` 1:1 (SQL is the DDL source of truth) (`packages/shared-types/README.md` line 3; `packages/db/README.md` line 3).
- **Observed:** `packages/shared-types/src/` exists but is **empty** — the directory was created as a placeholder with no `index.ts` or `events.ts`, despite the README showing `// src/events.ts — excerpt` (`packages/shared-types/README.md` line 6).

**Barrel Files:**
- **Not detected.** No `index.ts` / `index.tsx` exists anywhere in the tree.
- **Prescription:** define the policy before the first module lands. Recommended: **one barrel per workspace package only** (`packages/shared-types/src/index.ts`, `packages/ui-kit/src/index.ts`), and **no barrels inside `services/api/src/*`** — deep imports are what make the promised "extract module into its own service" (ADR-001 exit strategy) a compile-time-safe move, and barrels are what silently create the import cycles the declared architecture lint forbids.

## Gaps and First Moves (no code detected)

A new contributor should establish the following **before any feature work**, in this order:
1. Root `package.json` + workspace definition (pnpm workspaces or npm workspaces) and a `package.json` in each of `apps/*`, `services/*`, `packages/*` — currently none exist, so `docker-compose.yml` build contexts (`build: ./services/api`, `./services/worker`, `./services/voice-gateway`) point at directories with no Dockerfile and no manifest.
2. `tsconfig.base.json` (strict, source of truth) + per-package `tsconfig.json`.
3. `eslint.config.js` + Prettier/Biome config + `lint`/`format` scripts, wiring the two declared architecture lints (acyclic module graph, RLS-with-`branch_id`).
4. `packages/shared-types/src/index.ts` generated from `docs/contracts/03-event-catalog.md` with zod schemas, since every other package depends on it.
5. `packages/db/schema.prisma` generated from `docs/data/schema.sql`.

---
*Convention analysis: 2026-11-22*
