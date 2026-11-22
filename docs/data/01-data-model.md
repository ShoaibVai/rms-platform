# 01 — Data Model (PostgreSQL 16)

Full DDL: [`schema.sql`](./schema.sql). Type-safe access via Prisma (`packages/db`).

> **Enforced by CI:** `pnpm db:parity` diffs `schema.sql` against the Prisma migrations;
> `pnpm db:lint-rls` fails if any table carrying `branch_id`/`org_id` lacks RLS.
> Primary keys use `rms_uuid_v7()`; the runtime role is `rms_app` (no `BYPASSRLS`).

## 1. Design rules

1. **Tenancy**: `organizations` → `branches`. Operational rows carry `branch_id`; catalog rows (`menu_*`, `ingredients`, `suppliers`) carry `org_id` with per-branch overrides. RLS enforces branch scope (ADR-004).
2. **Snapshots**: order items copy `name_snapshot`, `unit_price_snapshot`, allergen and modifier names at order time — menus can change freely, historical tickets/reports never shift.
3. **Outbox**: every state change that other services must learn about writes `outbox_events` **in the same transaction** (ADR-003).
4. **Money**: `NUMERIC(12,2)`; percentages `NUMERIC(5,2)`.
5. **i18n**: translatable text in `JSONB` (`{"en": "...", "bn": "..."}`), per CUS-13/TEC-10.

## 2. ER overview (core clusters)

```mermaid
erDiagram
    ORGANIZATIONS ||--o{ BRANCHES : owns
    ORGANIZATIONS ||--o{ MENU_CATEGORIES : catalog
    ORGANIZATIONS ||--o{ MENU_ITEMS : catalog
    ORGANIZATIONS ||--o{ INGREDIENTS : catalog
    ORGANIZATIONS ||--o{ GUESTS : crm
    ORGANIZATIONS ||--o{ STAFF_USERS : employs
    BRANCHES ||--o{ BRANCH_MENU_OVERRIDES : prices_avail
    BRANCHES ||--o{ RESTAURANT_TABLES : floor
    BRANCHES ||--o{ ORDERS : operations
    BRANCHES ||--o{ RESERVATIONS : books
    BRANCHES ||--o{ SHIFTS : runs
    BRANCHES ||--o{ BRANCH_INVENTORY : stocks
    MENU_CATEGORIES ||--o{ MENU_ITEMS : contains
    MENU_ITEMS ||--o{ BRANCH_MENU_OVERRIDES : overridden_by
    MENU_ITEMS ||--o{ RECIPES : costed_by
    MENU_ITEMS ||--o{ ORDER_ITEMS : ordered_as
    MENU_ITEMS ||--o{ MENU_ITEM_MODIFIER_GROUPS : has
    MODIFIER_GROUPS ||--o{ MODIFIERS : offers
    MODIFIER_GROUPS ||--o{ MENU_ITEM_MODIFIER_GROUPS : binds
    INGREDIENTS ||--o{ RECIPE_ITEMS : used_in
    INGREDIENTS ||--o{ BRANCH_INVENTORY : stocked_as
    INGREDIENTS ||--o{ INVENTORY_MOVEMENTS : moves
    RECIPES ||--o{ RECIPE_ITEMS : composed_of
    ORDERS ||--o{ ORDER_ITEMS : contains
    ORDER_ITEMS ||--o{ ORDER_ITEM_MODIFIERS : carries
    ORDERS ||--o{ ORDER_EVENTS : audits
    ORDERS ||--o{ PAYMENTS : settled_by
    ORDERS ||--o{ BILL_SPLITS : divided_by
    GUESTS ||--o{ RESERVATIONS : makes
    GUESTS ||--o{ LOYALTY_ACCOUNTS : earns
    LOYALTY_ACCOUNTS ||--o{ LOYALTY_TRANSACTIONS : accrues
    STAFF_USERS ||--o{ STAFF_BRANCH_ROLES : assigned
    STAFF_USERS ||--o{ SHIFTS : opens
    STAFF_USERS ||--o{ TIME_ENTRIES : clocks
    RESTAURANT_TABLES ||--o{ ORDERS : hosts
    RESTAURANT_TABLES ||--o{ VOICE_SESSIONS : originates
    BRANCHES ||--o{ VOICE_SESSIONS : scopes
    VOICE_SESSIONS ||--o{ VOICE_TURNS : records
    SUPPLIERS ||--o{ PURCHASE_ORDERS : receives
    PURCHASE_ORDERS ||--o{ PURCHASE_ORDER_ITEMS : lists
```

## 3. Cluster notes

### Tenancy & identity
- `staff_branch_roles` is the assignment join (one staff user can hold different roles in different branches, matching MGT-10).
- `roles` are org-defined; `permissions` is a fixed catalog keyed like `orders.void` / `inventory.adjust` — matches the permission matrix grid (UI-32).

### Menu & availability (CUS-02, MGT-16)
- Effective availability = `menu_items.is_active` AND `branch_menu_overrides.is_available` AND `available_count > 0`. 86-ing flips the override and emits `item.sold_out`.
- `menu_version` on branches enables guest PWA cache revalidation (`ETag`).

### Ordering (CUS-01/04/12, OPS-01/04)
- `orders.channel ∈ {qr, waiter, voice}` — one pipeline regardless of producer; voice is just another channel (key to Phase-2 attach).
- Voids/comps are rows, not deletions: `order_events(type='item.voided', payload={reason, approved_by})` with manager approval id — audit-friendly (OPS-04/06).
- `order_items.station` is denormalized at fire time from the menu item, driving KDS routing.

### Inventory & recipes (MGT-02/03)
- Double-entry style `inventory_movements` (`purchase | sale | waste | adjustment`) — current level is derived and cached in `branch_inventory`.
- Deduction on sale happens via worker consuming `order.fired` (per recipe × qty), so stock math never blocks the kitchen.

### CRM & loyalty (MGT-11/12)
- Guests are org-level; `segment` recomputed nightly (`new | regular | lapsed | vip`), `loyalty_transactions` is the points ledger (never mutate balances directly).

### Voice analytics (MGT-18)
- `voice_sessions.outcome` + `voice_turns` (latency per stage, tool calls, STT confidence) feed the funnel chart; transcripts auto-purge per retention policy.

### Platform
- `outbox_events`: at-least-once relay; consumers idempotent by `(event_type, aggregate_id, seq)`.
- `audit_logs`: append-only, `before/after` JSONB, covers every admin mutation (TEC-09).

## 4. Indexing strategy (summary — full list in DDL)

- Hot paths: open orders by branch (`orders(branch_id, status)`), ticket routing (`order_items(order_id, station, status)`), menu by branch (`branch_menu_overrides(branch_id, menu_item_id)` unique), session lookup (`guest_sessions(token)` unique).
- Partial index `outbox_events(published_at) WHERE published_at IS NULL` — the relay queue stays O(pending).
- BRIN on `order_events(at)`, `inventory_movements(at)` — append-only time series.
