# 02 — Container View (C4 Level 2)

## 1. Stack summary

| Layer | Choice | Rationale (ADR) |
|---|---|---|
| Language | TypeScript end-to-end | One language, shared types between API, workers, frontends, voice gateway |
| API | Hono 4 (modular monolith) | ADR-001, ADR-010 |
| Realtime | Socket.IO + Redis adapter | ADR-002 |
| Events | Transactional outbox → Redis Streams | ADR-003 |
| DB | PostgreSQL 16 + Drizzle ORM | ACID, RLS tenancy (ADR-004, ADR-011) |
| Cache/queue | Redis 7 (Streams + pub/sub; BullMQ not used) | |
| Frontends | React 18 + Vite PWAs (Workbox) | ADR-006 |
| Voice | Node voice-gateway; managed STT/TTS behind adapters | ADR-005, ADR-012 |
| Payments | Merchant-owned payment QR; Stripe/Razorpay adapters disabled | ADR-007, ADR-009 |

## 2. Container diagram

```mermaid
flowchart TB
    subgraph clients["Client Tier (PWAs)"]
        GW["Guest Web PWA\nQR menu + voice UI + payment\nReact 18 / Vite / Workbox"]
        SW["Staff App PWA\norder taking, tableside actions\nReact 18 / Vite"]
        KD["KDS App\nlive tickets, station tabs, bump\nReact 18 / Vite"]
        AW["Admin Web\nmenus, QR, inventory, reports\nReact 18 / Vite"]
    end

    subgraph edge["Edge"]
        NG["Nginx\nTLS, static PWA, reverse proxy,\nWebSocket upgrade, rate limit"]
    end

    subgraph core["Application Tier (private)"]
        API["api — Hono modular monolith\nREST + Socket.IO · auth/RBAC · orders ·\nmenu · inventory · CRM · reports"]
        WRK["worker — Redis Stream consumers\nKOT/receipt printing (ESC/POS) ·\nemail/SMS/WhatsApp · report builds ·\nloyalty accrual · outbox relay"]
        VG["voice-gateway — Node.js\nWS audio streaming · STT adapter ·\nLLM tool-calling agent · TTS adapter ·\nconversation state machine (Redis)"]
    end

    subgraph data["Data Tier"]
        PG[("PostgreSQL 16\noperational data + outbox + audit")]
        RD[("Redis 7\nRedis Streams · socket fan-out ·\nsession state · rate limits")]
        OS[("Object Storage (MinIO/S3)\nmenu images · receipt PDFs ·\nvoice session artifacts")]
    end

    subgraph ext["External"]
        PAY["Payment gateways"]
        AI["STT / LLM / TTS providers"]
        MSG["WhatsApp / SMS / Email"]
        PRN["Thermal printers (LAN/BT)"]
    end

    GW -->|"HTTPS REST /g/*"| NG
    SW & KD & AW -->|"HTTPS REST + WSS"| NG
    GW <==>"WSS /voice/stream"| NG

    NG --> API
    NG --> VG

    API --> PG
    API --> RD
    API -->|"publishes outbox rows"| PG
    WRK -->|"outbox → Redis Streams"| PG
    WRK --> RD
    WRK --> OS
    WRK -->|"print jobs"| PRN
    WRK -->|"notifications"| MSG
    WRK -->|"capture webhooks fanout"| RD

    VG <==>"streaming audio + transcripts"| AI
    VG -->|"tool calls → domain events"| API
    VG -->|"session state"| RD
    VG -->|"session artifacts"| OS

    API -->|"charge / refund / verify webhook"| PAY
    API -->|"emit to sockets (Redis adapter)"| RD
```

Solid arrows = request/response; double arrows = persistent streaming connections.

## 3. Container responsibilities and spec traceability

| Container | Responsibility | Delivers |
|---|---|---|
| **Guest Web PWA** | SCR-01…07: greeting/persona, visual menu, live cart, order tracking, split-bill payment, offline shell | CUS-01…14, TEC-05, TEC-10 |
| **Staff App PWA** | SCR-03/04 staff mode: one-tap fire, mobile order taking, tableside void/comp with manager approval | OPS-01, 04, 05 |
| **KDS App** | SCR-08/09: ticket cards with aging color, station tabs, bump, expo consolidation, offline banner | OPS-02, 03, 07, 09, TEC-01 |
| **Admin Web** | SCR-10…17: dashboard, menu/QR builder, floor plan, inventory/recipes, scheduling, CRM, reports, RBAC | MGT-01…18 |
| **api (Hono)** | Domain logic, REST, Socket.IO namespaces, outbox writes, RBAC enforcement, gateway adapters | TEC-03, 08, 09 |
| **worker** | Async side effects: printing (OPS-09/TEC-04), messaging (MGT-15), reports (MGT-09/17), loyalty (MGT-12), outbox relay (TEC-08) | |
| **voice-gateway** | TEC-07 pipeline, CUS-11…14, CUS-02 interruption handling (UI-18), MGT-18 session capture | |
| **PostgreSQL** | System of record; outbox table guarantees event/DB atomicity | |
| **Redis** | Queues, stream bus, socket fan-out across api replicas, voice session FSM state, rate limits | |

## 4. Key runtime flows (what talks to what)

1. **Guest places order (tap)** — Guest PWA → `api` REST (idempotency key) → Postgres tx: order rows + `outbox_events` row → commit → worker relays to Redis Stream → consumers fan out: Socket.IO `order.placed` to `kds:{branch}` rooms, KOT print job, inventory deduction.
2. **86 an item** — KDS/admin marks sold out → `api` updates `branch_menu_overrides` + outbox `item.sold_out` → socket broadcast to `menu:{branch}` room (Guest PWA live badge UI-17) and to active voice sessions (agent interrupts with alternatives, UI-18).
3. **Voice order** — Guest PWA ⇄ voice-gateway WSS: PCM up → STT → LLM tool calls (`add_item`, `set_modifier`…) → tool execution via `api` internal REST (service token) → same domain events → live cart/menu sync back to the PWA over the guest's socket room.
4. **Payment** — Guest PWA shows the branch's merchant payment QR → the guest claims a share (equal split, tip) → `api` records the claim → staff confirms in the staff app → `payment.captured` → receipt + one-tap review link (CUS-05). Stripe/Razorpay webhook routes remain for compatibility; their adapters are disabled stubs (ADR-009).
5. **Offline branch** — WAN down: PWAs switch to service-worker-cached menu + IndexedDB outbox; KDS keeps serving from local state; on reconnect, queued mutations replay with idempotency keys (ADR-006).

## 5. What is deliberately NOT split into microservices

Orders, menu, inventory, CRM, reservations, reporting all live as Hono modules in one deployable (ADR-001, ADR-010). Only two processes are split out because their scaling and failure profiles differ: **voice-gateway** (long-lived WS streams, bursty AI latency) and **worker** (blocking I/O: printers, messaging, heavy report queries). See `docs/architecture/03-component-views.md` for the module map.
