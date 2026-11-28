# 03 — Component Views (C4 Level 3)

## 1. `api` — Hono module map

One deployable, one directory per bounded context (see AGENTS.md §5A). Modules communicate **only** through application services and the outbox — no cross-module DB writes. Every module owning data exposes a `*.service.ts` facade; a module can later be extracted into its own service without changing contracts (ADR-001 exit strategy).

```mermaid
flowchart TB
    subgraph api["api — Hono"]
        direction TB
        AUTH["auth\nJWT issue/refresh · RBAC middleware ·\nguest table-token middleware"]
        TEN["tenancy\norgs · branches · branch scoping\n· menu overrides scope"]
        MENU["menu\ncategories · items · modifiers ·\nbranch overrides · 86-ing"]
        QR["qr\nper-table tokens · QR PNG/SVG\n· session bootstrap"]
        ORD["ordering\ncart → order · fire · void/comp ·\napprovals · bill split"]
        KDS["kds\nstation routing · ticket aging ·\nbump · expo consolidation"]
        FLR["floor\nzones · tables · status FSM ·\nwaitlist"]
        RSV["reservations\nslots · availability ·\ndouble-booking guard"]
        INV["inventory\ningredients · deduction on sale ·\nwaste · low-stock · recipes/costing"]
        PROC["procurement\nsuppliers · POs · goods receipts"]
        CRM["crm\nguest profiles · segments ·\nloyalty · reviews inbox"]
        STF["staffing\nroles · scheduling · time clock ·\nshift/cash reconciliation · tips"]
        PAY["payments\ngateway adapters (Stripe/Razorpay) ·\nwebhooks · refunds · receipts"]
        REP["reports\nKPI aggregation · P&L ·\nheatmap · custom builder ·\nvoice funnel (MGT-18)"]
        AUD["audit\nwho-did-what on every mutation"]
        EVT["events\noutbox writer · stream relay ·\nsocket emitters"]
    end

    ORD --> EVT
    MENU --> EVT
    KDS --> EVT
    FLR --> EVT
    PAY --> EVT
    RSV --> EVT
    INV --> EVT
    CRM --> EVT
    STF --> EVT
    EVT --> OUT[("outbox_events")]
```

### Order of a request (vertical slice example)

`Hono route → middleware (JWT/RBAC + branch scope + zod validator) → service (tx: domain tables + outbox) → Drizzle → commit`. Cross-module effects (e.g., sale → inventory deduction) are **eventual**: `order.placed` event → worker executes deduction with `+qty` accounting, so kitchen is never blocked by stock math.

## 2. Ordering + KDS component view

```mermaid
flowchart LR
    subgraph guest["Guest PWA"]
        CART["Durable cart (Postgres)\n+ optimistic overlay\n+ IndexedDB outbox"]
        MENUV["Menu view\n(live via menu:branch room)"]
    end
    subgraph api["api"]
        ORD["ordering module"]
        EVTO["outbox"]
        SOCK["Socket.IO gateway\nrooms: kds:branchId, station:s:id,\norder:orderId, menu:branchId"]
    end
    subgraph worker["worker"]
        RELAY["outbox relay →\nRedis Streams"]
        PRINT["print consumer\nESC/POS → KOT"]
        DEDUCT["inventory consumer\nauto-deduct · low-stock"]
        NOTIF["notify consumer\nSMS / WhatsApp / email"]
    end
    subgraph kds["KDS App"]
        TICKETS["Ticket board\nstate: local mirror + WS deltas"]
    end

    CART -->|"POST /g/orders (Idempotency-Key)"| ORD
    ORD --> EVTO
    EVTO --> RELAY
    RELAY --> SOCK
    SOCK -->|"order.placed / order.item_added"| TICKETS
    RELAY --> PRINT
    RELAY --> DEDUCT
    RELAY --> NOTIF
    SOCK -->|"item.sold_out"| MENUV
    KDS -->|"POST /s/kds/tickets/:id/bump"| ORD
```

### Station routing rule (OPS-03)

Each `menu_items.prep_station ∈ {grill, fry, cold, bar, pastry, expo}`. On `order.fired`, the ordering service emits one `kds.ticket.routed` event **per station** with the subset of items; expo view re-merges by `order_id`. Bumping the last active station item emits `order.ready` → guest status screen (CUS-06) and table-status hint.

### Ticket aging (UI-19)

Aging is **computed client-side** from `fired_at` carried in the ticket payload (green < 8 min, amber < 15, red ≥ 15, thresholds configurable per branch) — no server polling loop; the server only pushes state deltas.

## 3. Tenancy and branch scoping (MGT-10)

- All operational rows carry `branch_id` (FK → branches). Postgres **RLS policies** enforce `branch_id ∈ current_setting('rms.branch_ids')` for staff sessions (ADR-004).
- Menu is **org-level** (`menu_*` tables carry `org_id`); per-branch `branch_menu_overrides` carry price override, availability (86 flag), and visibility. Effective menu = org catalog ⨝ branch overrides.
- Reports aggregate within org; cross-branch views union branch partitions by `branch_id` list in the JWT.
- Branch switching in Admin (UI-35) = re-scoped token, not a re-login.

## 4. Admin web component view (SCR-10…17)

```mermaid
flowchart TB
    subgraph admin["Admin Web (React)"]
        DASH["Dashboard\nKPI cards + live floor/KDS widget\n(WS room branch:id)"]
        MQR["Menu & QR builder\nCRUD + per-table QR sheet export"]
        FLRP["Floor plan editor\ndrag-drop canvas → tables/zones JSON"]
        INVR["Inventory & recipes\nstock levels · recipe cost editor"]
        STR["Staff & scheduling\nrota + time clock"]
        RPTS["Reports\ncharts, heatmap, voice funnel"]
        CRMS["CRM & loyalty\nprofiles, segments, rewards"]
        SETT["Settings · RBAC matrix ·\nintegrations · deployment"]
    end
    subgraph apis["api"]
        ADMAPI["admin REST (JWT + role ≥ manager)"]
        REPW["report queries (read replicas)"]
    end
    DASH & MQR & FLRP & INVR & STR & RPTS & CRMS & SETT --> ADMAPI
    RPTS --> REPW
```

Heavy report queries (`MGT-09/17`) run against a **read replica** through the same `api` (connection routed by query tag), and long builds (export XLSX/PDF) are enqueued to the worker with a download URL pushed when done.

## 5. Offline strategy per surface (TEC-01, ADR-006)

| Surface | Cached | Queued (IndexedDB outbox) | Conflict policy |
|---|---|---|---|
| Guest PWA | Menu (versioned), order state | Order submit, help request | Idempotency-Key; server is source of truth; stale menu diffs replayed |
| Staff PWA | Floor + menu + open orders | Order create/fire, item voids | Last-write-wins per item; voids need manager approval after replay |
| KDS | Ticket mirror (IndexedDB) | Bumps | Bump is idempotent (`ticket_id` + `item_id` unique); replay safe |
| Admin | Read-only cache | Nothing (degrades to banner) | n/a |

Sync protocol: on reconnect, client sends `X-Last-Event-Id` (per stream cursor); server replays missed outbox events for its rooms, then deduplicates queued mutations via Idempotency-Key.
