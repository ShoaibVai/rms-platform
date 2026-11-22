# External Integrations

**Analysis Date:** 2026-11-22

> **Baseline reality check:** no integration has any implementation. There is **no `package.json`**, so no SDK (Stripe, Deepgram, ElevenLabs, OpenAI, `socket.io`, `bullmq`, `ioredis`, `prisma`, `zod`) is installed anywhere in the repo. Integrations are defined by (a) docs/ADRs, (b) keys in `.env.example`, (c) env blocks in `docker-compose.yml`, and (d) the DDL in `docs/data/schema.sql`. Every item below is **Specified only — not implemented** unless explicitly marked otherwise.

## APIs & External Services

### Payment gateways (ADR-007, SAQ-A)
- **Stripe** — specified. Keys `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` (`.env.example` lines 15–16); `STRIPE_WEBHOOK_SECRET` passed to the `api` container (`docker-compose.yml` line 41); checkout iframe allowed by CSP `frame-src https://js.stripe.com` (`infra/nginx/nginx.conf` line 24).
- **Razorpay** — specified. `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (`.env.example` lines 17–19); CSP `frame-src https://checkout.razorpay.com`; `"provider": "razorpay"` in the realtime payment payload (`docs/contracts/02-realtime-channels.md` line 78).
- **Cash** — a first-class `provider='cash'` flow, not an external API (`docs/adr/ADR-007-payment-abstraction-saqa.md` line 13).
- Contract: `PaymentProvider` interface (`createSession`, `verifyWebhook`, `refund`, `parseMethod`) in the `payments` module (`services/api/README.md` line 20; ADR-007 line 10). Hosted-checkout only — RMS stores `provider_ref` + amount/method/status, never PAN (`docs/security/01-security-rbac-pci.md` line 67).
- Persistent traces present in DDL: `payments.provider` constrained by comment `stripe | razorpay | cash` and `UNIQUE (provider, provider_ref)` (`docs/data/schema.sql` lines 422–437).

### Voice AI providers (ADR-005, Phase 2)
The whole pipeline is behind adapters, selected **per branch** via `branches.voice_config` JSONB (`docs/data/schema.sql` line 35).
- **STT — Deepgram** (default): `STT_PROVIDER=deepgram` (`.env.example` line 22; `docker-compose.yml` line 68), `STT_API_KEY`; streaming with interim results for barge-in (`docs/adr/ADR-005-voice-provider-adapter.md` line 11). Self-host fallback: **faster-whisper** (`docs/architecture/04-voice-pipeline.md` line 96; named `whisper-local` in `services/voice-gateway/README.md` line 10).
- **TTS — ElevenLabs** (default): `TTS_PROVIDER=elevenlabs` (`.env.example` line 24; `docker-compose.yml` line 70), `TTS_API_KEY`; streaming, sentence-chunked. Fallback: **Piper** (`piper-local`) (`docs/architecture/04-voice-pipeline.md` line 96).
- **LLM — OpenAI-compatible tool-calling endpoint**: `LLM_BASE_URL=https://api.openai.com/v1` (default) and `LLM_API_KEY` (`.env.example` lines 26–27; `docker-compose.yml` lines 72–73). The interface, not the vendor, is the contract — self-hosted **vLLM** is an intended target (`docs/adr/ADR-005-voice-provider-adapter.md` line 12).
- Latency budget: ≤1.3 s perceived, staged STT 300 ms / LLM 500 ms / tool 200 ms / TTS 300 ms (`docs/architecture/04-voice-pipeline.md` §4).
- Prerequisite: `STT_PROVIDER`/`TTS_PROVIDER`/`LLM_*` are only consumed by the `voice-gateway` container, which sits behind the `voice` compose profile (`docker-compose.yml` lines 62–77).

### Internal service-to-service API (not third-party, but a real boundary)
- `voice-gateway` → `api` at `API_INTERNAL_URL=http://api:3000/i` with `INTERNAL_SERVICE_TOKEN` (`docker-compose.yml` lines 66–67); mTLS in cloud, shared secret on-prem (`docs/security/01-security-rbac-pci.md` line 40).
- Surface: `/i/cart/*`, `/i/menu/*`, `/i/human-help`, `/i/cart/checkout` (`docs/contracts/01-rest-api.md` §4). The agent has **no direct DB access** (`services/voice-gateway/README.md` line 18).
- `worker` also authenticates with `INTERNAL_SERVICE_TOKEN` (`docker-compose.yml` line 53).

### Messaging (worker `notify` consumer)
- **Email (SMTP)** — `SMTP_URL` (`.env.example` line 31; `docker-compose.yml` line 55); used for receipt emails with one-tap review link (`services/worker/README.md` line 11).
- **WhatsApp Cloud/Meta API** — `WHATSAPP_API_URL`, `WHATSAPP_API_TOKEN` (`.env.example` lines 32–33); inbound booking webhook from Meta (`docs/contracts/01-rest-api.md` line 112); pay-on-reconnect links during WAN outages (`docs/architecture/05-deployment-topology.md` line 43).
- **SMS** — specified generically ("SMS/WhatsApp/email", `services/worker/README.md` line 11; `docs/contracts/03-event-catalog.md` line 13). **No provider, SDK, or env var named** — e.g. Twilio is Not detected.
- No messaging SDK in any manifest (none exists); no provider-specific request/response contracts documented.

### Thermal printers (ESC/POS)
- LAN/BT printers reached directly from `worker`: `PRINTER_ENDPOINTS=tcp://192.168.1.50:9100,...` (`.env.example` line 30; `docker-compose.yml` line 54).
- ESC/POS formatting, print log, and reprint path in `services/worker/README.md` line 9; reprint REST trigger `POST /s/kds/tickets/{orderId}/reprint` (`docs/contracts/01-rest-api.md` line 76).
- Cloud topology replaces direct printing with a site-local print agent or cloud-print relay (`docs/architecture/05-deployment-topology.md` line 12).
- No printer library (e.g. `node-thermal-printer`) is named or installed.

### Object storage
- **MinIO / S3** — `S3_ENDPOINT=http://minio:9000`, `S3_BUCKET=rms-media`, plus `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` (`.env.example` lines 36–39); `minio/minio` container with `miniodata` volume (`docker-compose.yml` lines 80–88).
- Used for menu images, receipt PDFs, report exports (XLSX/PDF), and audit hash-chain anchors (`docs/architecture/02-container-view.md` line 41; `docs/architecture/05-deployment-topology.md` line 85; `docs/security/01-security-rbac-pci.md` line 78).
- Only `worker` is wired to object storage in the container diagram (`docs/architecture/02-container-view.md` line 63).
- `payments.receipt_url` and `payments` receipt fields exist in DDL (`docs/data/schema.sql` line 433).

### Other external systems named but not specified
- **Review platforms** (Google / Yelp / TripAdvisor) — appear only in the C4 context diagram with "review fetch / reply" (`docs/architecture/01-system-context.md` lines 30, 46). **No endpoint, credential, or adapter** anywhere.
- **Payroll provider** — `POST /a/payroll/run` "owner; integration adapter" (`docs/contracts/01-rest-api.md` line 97) and a `shift.closed` → "payroll export" consumer (`docs/contracts/03-event-catalog.md` line 76). **Provider unnamed, no env var.**
- **`GET /a/integrations`** — an admin settings endpoint exists in the contract (`docs/contracts/01-rest-api.md` line 100) and an "integrations" panel in the admin component view (`docs/architecture/03-component-views.md` line 107). It is a UI/API surface for configuration, not an integration itself.

### Client ↔ server realtime
- **Socket.IO** over the Redis adapter, namespaces `/guest`, `/staff`, `/kds`, `/admin`; rooms `kds:{branch}`, `station:{branch}:{station}`, `menu:{branch}`, `order:{id}`, `branch:{id}`, `help:{branch}`, `reservation:{branch}` (`docs/adr/ADR-002-websocket-realtime.md` line 9; `docs/contracts/02-realtime-channels.md`).
- nginx proxies `/<surface>/socket.io/` with `Upgrade`/`Connection: upgrade` and 3600 s read timeout (`infra/nginx/nginx.conf` lines 35–42); `/voice/` proxied separately to `voice-gateway:3100` with `proxy_buffering off` (lines 47–55).
- Reconnect replay via `X-Last-Event-Id` header (`docs/adr/ADR-006-offline-first-pwa.md` line 14).

## Data Storage

**Databases:**
- **PostgreSQL 16** — `postgres:16-alpine` (`docker-compose.yml` line 7), system of record. DDL present: `docs/data/schema.sql` (~45 tables). Extensions `pgcrypto` and `citext` (lines 8–9). UUID PKs via `gen_random_uuid()`.
- Tenancy: shared schema + `branch_id`/`org_id` discriminators + **row-level security**; app sets `SET LOCAL rms.branch_ids` per transaction (`docs/data/schema.sql` lines 562–578; `docs/adr/ADR-004-shared-schema-tenancy.md`).
- Types: `NUMERIC(12,2)` money, `jsonb` for i18n/voice/audit payloads, `brin` index on `audit_logs.occurred_at` (`docs/data/schema.sql` line 560).
- Partition candidates: `order_events`, `inventory_movements`, `audit_logs` (`docs/nfr/01-capacity-nfr.md` line 33).
- Schema bootstrapping: mounted into `/docker-entrypoint-initdb.d/00-schema.sql` for first boot; Prisma migrations intended for real deployments (`docker-compose.yml` lines 14–15).
- Report reads are intended to route to a **read replica** (`docs/architecture/03-component-views.md` line 117) — no replica configured in `docker-compose.yml`.

**File/Object Storage:**
- MinIO (S3 API) — see above. Bucket `rms-media`. Volumes `miniodata` (`docker-compose.yml` lines 86–87, 119).

**Caching / queues / streams:**
- **Redis 7** with AOF persistence (`docker-compose.yml` lines 22–26; volume `redisdata`).
- Roles: BullMQ queues (`outbox-relay`, `rms:events`, `report-build`, `retention`), Redis Streams event bus with consumer groups and `rms:events:dlq`, Socket.IO adapter fan-out, voice session FSM (`services/worker/README.md`; `docs/adr/ADR-003-outbox-eventing.md`).
- Durable state never depends on Redis — queues drain to the Postgres outbox (`docs/architecture/05-deployment-topology.md` line 85).

**Client-side storage:**
- **IndexedDB** outbox + caches in every PWA: Dexie on guest (`apps/guest-web/README.md` line 7), ticket mirror on KDS (`apps/kds-app/README.md` line 6), order/fire queue on staff (`apps/staff-app/README.md` line 8). Admin caches read-only and queues nothing (`docs/architecture/03-component-views.md` line 126).
- **Service worker / Workbox** for app-shell and menu precache with `menu_version` ETag revalidation (`docs/adr/ADR-006-offline-first-pwa.md` lines 11–14).

**Prisma:**
- Specified as the only DB access layer (`packages/db/README.md`; "Prisma parameterized only", `docs/security/01-security-rbac-pci.md` line 83). **No `schema.prisma` and no `prisma/` directory exist** — the SQL file is the de-facto source of truth.

## Authentication & Identity

All specified in `docs/security/01-security-rbac-pci.md` §2–3 and `docs/data/schema.sql` §2; **no auth code or library is present**.

| Surface | Mechanism | Evidence |
|---|---|---|
| Staff / Admin | JWT access token, **RS256**, claims `branch_ids`, `org_id`, `role_keys`; 15 min lifetime; refresh rotation with reuse detection | security doc line 38; `refresh_tokens.revoked_at` in `docs/data/schema.sql` line 84 |
| Guest | Opaque signed session token (**HMAC**, table-scoped, no PII); minted from QR token at `POST /g/session`; invalidated when table returns to `available` | security doc line 39; `docs/contracts/01-rest-api.md` line 16 |
| Voice-gateway → api | Service token — mTLS in cloud, shared secret on-prem; rotated per deploy | security doc line 40; `INTERNAL_SERVICE_TOKEN` in `.env.example` line 12 |
| KDS device | Long-lived device token + PIN re-auth on role change; 15 min idle timeout | security doc line 41 |
| Passwords | **argon2id**, min 10 chars, breach-list check | security doc line 43 |
| Socket.IO | Auth in middleware (JWT or guest token); room joins validated server-side | `docs/contracts/02-realtime-channels.md` line 14 |

- RBAC: permission keys `{module}.{action}` mapped through `roles` → `role_permissions`; roles `waiter | chef | expo | manager | admin | owner` (`docs/data/schema.sql` lines 57–84; security doc §3).
- Enforcement is three-layered: NestJS guard + Postgres RLS + append-only audit log with before/after diff (`docs/security/01-security-rbac-pci.md` line 63; `audit_logs` in `docs/data/schema.sql` lines 545–560).
- **No OAuth/SSO, Clerk, Auth0, Keycloak, or Cognito** is named. `staff_users.password_hash` may be null for "SSO-only account" (`docs/data/schema.sql` line 52), but no SSO provider is specified.
- Guest loyalty lookup is OTP-verified (`GET /g/loyalty?phone=`, `docs/contracts/01-rest-api.md` line 53); no OTP/SMS vendor is named.

## Monitoring & Observability

**Present (config only):**
- `infra/prometheus.yml` — 15 s scrape interval; jobs `api:3000` (`/metrics` via `prom-client`), `worker:3101`, `voice-gateway:3102`.
- Alert intent documented as comments (no rule files): `outbox_pending > 100 for 2m`, `socket_delivery_seconds p99 > 0.45`, `voice_turn_latency p99 > 1.5s`, `dlq stream length > 0` (`infra/prometheus.yml` lines 13–17).
- **Grafana** container, no dashboards provisioned (`docker-compose.yml` lines 111–114).
- Compose profile `observability` (`docker-compose.yml` lines 104–114).

**Specified only — not implemented:**
- **OpenTelemetry** traces spanning `PWA → nginx → api → outbox → worker → socket`, `traceparent` propagated through event payloads; `OTEL_EXPORTER_OTLP_ENDPOINT` env var (`.env.example` line 42; `docs/nfr/01-capacity-nfr.md` line 54).
- **pino** structured JSON logs with request + trace IDs, PII-scrubbed, shipped to **Loki** (`docs/nfr/01-capacity-nfr.md` line 56; `docs/security/01-security-rbac-pci.md` line 69). `LOG_LEVEL=info` (`.env.example` line 43).
- **Tempo** for traces (`docs/architecture/05-deployment-topology.md` line 61).
- **Blackbox/synthetic probes** every 5 min asserting QR session → order → KDS ticket < 500 ms (`docs/nfr/01-capacity-nfr.md` line 57).
- Metric names implied: `socket_delivery_seconds`, `outbox_pending`, `stt_confidence_avg`, voice funnel counters (`docs/nfr/01-capacity-nfr.md` §4).
- No Sentry, Datadog, New Relic, or other APM — Not detected.

## CI/CD & Deployment

**Present:** none. No `.github/`, `.gitlab-ci.yml`, `.circleci/`, `Jenkinsfile`, `azure-pipelines.yml`, or `.dockerignore` in the repo. No Dockerfile for any service, despite `build:` directives in `docker-compose.yml`.

**Specified only — not implemented:**
- Environment flow `dev (compose) → staging (cloud) → prod (tagged releases)` (`docs/architecture/05-deployment-topology.md` line 75).
- Migrations: Prisma migrate, expand-contract, never destructive in a release (line 76; `packages/db/README.md`).
- CI gates: Semgrep SAST, dependency/Trivy scan failing on high, ZAP baseline DAST nightly, authZ role×endpoint matrix test, chaos/offline replay tests, contract tests for zod schemas (`docs/security/01-security-rbac-pci.md` §7; `packages/shared-types/README.md` line 42).
- A **CI architecture lint** is required to keep the NestJS module import graph acyclic and forbid cross-module Prisma model imports (`services/api/README.md` line 31; `docs/adr/ADR-001-modular-monolith.md` line 18), plus a lint failing any table with `branch_id` lacking RLS (`docs/adr/ADR-004-shared-schema-tenancy.md` line 18).
- Deployment targets: Docker Compose on-prem; Kubernetes/ECS in cloud with HPA on CPU+WS-conn-count (api), active sessions (voice), queue depth (worker) (`docs/architecture/05-deployment-topology.md` §3).
- Static PWA assets are expected under `./apps/*/dist` and served by nginx (`docker-compose.yml` lines 97–100) — no build step produces them.

## Environment Configuration

All integration credentials are declared in `.env.example`:

| Integration | Variables | Consumed by |
|---|---|---|
| Postgres | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`; `DATABASE_URL` built in compose | `postgres`, `api`, `worker` |
| Redis | `REDIS_URL` (`redis://redis:6379`) | `api`, `worker`, `voice-gateway` |
| Auth | `JWT_PRIVATE_KEY`, `GUEST_TOKEN_SECRET`, `INTERNAL_SERVICE_TOKEN` | `api` (+ `worker`, `voice-gateway` for the service token) |
| Stripe | `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` | `api` (webhook secret only in compose) |
| Razorpay | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | `api` |
| STT | `STT_PROVIDER`, `STT_API_KEY` | `voice-gateway` |
| TTS | `TTS_PROVIDER`, `TTS_API_KEY` | `voice-gateway` |
| LLM | `LLM_BASE_URL`, `LLM_API_KEY` | `voice-gateway` |
| Printing | `PRINTER_ENDPOINTS` | `worker` |
| Email | `SMTP_URL` | `worker` |
| WhatsApp | `WHATSAPP_API_URL`, `WHATSAPP_API_TOKEN` | `worker` (not in compose env block) |
| Object storage | `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `S3_ENDPOINT`, `S3_BUCKET` | `minio`, `worker` |
| Observability | `OTEL_EXPORTER_OTLP_ENDPOINT`, `LOG_LEVEL` | all services |

- Secrets policy: never committed; cloud uses a secret manager, `.env.example` documents keys only (`docs/security/01-security-rbac-pci.md` line 89).
- Gap: `STRIPE_API_KEY`, `RAZORPAY_KEY_ID`/`_KEY_SECRET`, `S3_ENDPOINT`/`S3_BUCKET`, `WHATSAPP_API_*` are in `.env.example` but **not** forwarded into any container's `environment:` block in `docker-compose.yml`.
- Per-branch provider overrides (`branches.voice_config`) are DB-stored, not env — a deliberate alternative to env-var sprawl (`docs/adr/ADR-004-shared-schema-tenancy.md` line 12).

## Webhooks & Callbacks

**Inbound (signature-verified, idempotent):** declared in `docs/contracts/01-rest-api.md` §5 and `infra/nginx/nginx.conf` line 58 (`/webhooks` proxied to `api:3000`).

| Path | Provider | Handling | Dedupe |
|---|---|---|---|
| `POST /webhooks/payments/stripe` | Stripe | Verify `Stripe-Signature`; `payment_intent.succeeded` → `payment.captured` event → receipt job → order `closed` when settled | `webhook_events` PK `(provider, event_id)` |
| `POST /webhooks/payments/razorpay` | Razorpay | Verify HMAC; same outcome | same |
| `POST /webhooks/reservations/whatsapp` | Meta (WhatsApp) | Parse booking intent → pending reservation for manager confirmation | same |

- Idempotency store is real DDL: `webhook_events(provider, event_id, payload, received_at)` with `PRIMARY KEY (provider, event_id)` (`docs/data/schema.sql` lines 448–454).
- Webhooks are the **settlement source of truth** — UI closes from the `payment.captured` event, not the browser redirect (`docs/adr/ADR-007-payment-abstraction-saqa.md` line 11).
- Card metadata is stripped before persisting webhook payloads (`docs/security/01-security-rbac-pci.md` line 69).
- Webhook URLs are never derived from user input (SSRF guard, same doc line 86).

**Outbound webhooks:** Not detected / not specified. Outbound async effects are internal only (KOT print, email/SMS/WhatsApp via `worker`, object-storage writes).

**Internal event callbacks (not HTTP):**
- Transactional outbox → `rms:events` Redis Stream → consumers (socket emitter, kot-print, inventory-deduct, notify, loyalty, report rollups) with at-least-once delivery and DLQ (`docs/contracts/03-event-catalog.md` §1; `services/worker/README.md`).
- Realtime channel payloads per event type in `docs/contracts/02-realtime-channels.md`; envelope defined in `packages/shared-types/README.md` (`id`, `type`, `branch_id`, `occurred_at`, `payload`).

---
*Integration audit: 2026-11-22*
