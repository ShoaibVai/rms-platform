-- ============================================================================
-- RMS — Restaurant Management System · PostgreSQL 16 schema (target state P0→P2)
-- Conventions: snake_case, UUID v7 PKs, money NUMERIC(12,2), i18n JSONB,
--   {tenant scoping: org_id on catalog rows, branch_id on operational rows}
-- Tenancy enforcement via RLS (see bottom). Prisma models live in packages/db.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_bytes
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive emails

-- UUID v7 (time-ordered). PostgreSQL 16 has no native uuidv7(); this keeps
-- index locality for append-heavy tables (orders, events, audit) as specified.
CREATE OR REPLACE FUNCTION rms_uuid_v7() RETURNS uuid
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
    unix_ts_ms bytea;
    rand_bytes bytea;
    uuid_bytes bytea;
BEGIN
    -- 48-bit big-endian unix milliseconds
    unix_ts_ms := substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3);
    rand_bytes := gen_random_bytes(10);
    uuid_bytes := unix_ts_ms || rand_bytes;
    -- version 7 in the high nibble of byte 6, RFC 4122 variant in byte 8
    uuid_bytes := set_byte(uuid_bytes, 6, (get_byte(uuid_bytes, 6) & 15) | 112);
    uuid_bytes := set_byte(uuid_bytes, 8, (get_byte(uuid_bytes, 8) & 63) | 128);
    RETURN encode(uuid_bytes, 'hex')::uuid;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. TENANCY
-- ---------------------------------------------------------------------------
CREATE TABLE organizations (
    id            uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    name          text NOT NULL,
    slug          citext UNIQUE NOT NULL,
    currency      char(3) NOT NULL DEFAULT 'BDT',
    timezone      text NOT NULL DEFAULT 'Asia/Dhaka',
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE branches (
    id                  uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id              uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    code                citext NOT NULL,                       -- URL path segment: /{code}/{tableCode}
    name                text NOT NULL,
    locale              text NOT NULL DEFAULT 'en',            -- branch default locale (bn, en, ...)
    timezone            text NOT NULL DEFAULT 'Asia/Dhaka',
    tax_rate            NUMERIC(5,2)  NOT NULL DEFAULT 0,
    service_charge_rate NUMERIC(5,2)  NOT NULL DEFAULT 0,
    voice_persona_name  text,                                   -- UI-01, per-branch persona
    voice_persona_avatar_url text,
    voice_config        jsonb NOT NULL DEFAULT '{}',            -- STT/TTS/LLM provider + greeting script
    menu_version        bigint NOT NULL DEFAULT 1,              -- guest PWA cache revalidation
    address             jsonb NOT NULL DEFAULT '{}',
    is_active           boolean NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, code)
);

-- ---------------------------------------------------------------------------
-- 2. IDENTITY & RBAC (OPS-06, UI-32)
-- ---------------------------------------------------------------------------
CREATE TABLE staff_users (
    id            uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email         citext UNIQUE NOT NULL,
    phone         text,
    full_name     text NOT NULL,
    password_hash text,                     -- null => SSO-only account
    is_active     boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE roles (
    id      uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    key     text NOT NULL,                  -- waiter | chef | expo | manager | admin | owner
    name    text NOT NULL,
    UNIQUE (org_id, key)
);

CREATE TABLE permissions (
    id   text PRIMARY KEY,                  -- e.g. 'orders.void', 'inventory.adjust', 'menu.publish'
    description text NOT NULL
);

CREATE TABLE role_permissions (
    role_id       uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id text NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

-- One staff user may hold different roles in different branches (MGT-10)
CREATE TABLE staff_branch_roles (
    staff_id  uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    role_id   uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    PRIMARY KEY (staff_id, branch_id, role_id)
);

CREATE TABLE refresh_tokens (
    id          uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    staff_id    uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    token_hash  text NOT NULL,
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 3. FLOOR & TABLES (MGT-04, UI-30)
-- ---------------------------------------------------------------------------
CREATE TABLE floor_zones (
    id        uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    name      text NOT NULL,
    sort      int NOT NULL DEFAULT 0
);

CREATE TABLE restaurant_tables (
    id         uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id  uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    zone_id    uuid REFERENCES floor_zones(id) ON DELETE SET NULL,
    label      text NOT NULL,
    seats      int  NOT NULL DEFAULT 2,
    shape      text NOT NULL DEFAULT 'square',  -- square | round | rect
    x          int NOT NULL DEFAULT 0,          -- floor-plan editor canvas coords
    y          int NOT NULL DEFAULT 0,
    status     text NOT NULL DEFAULT 'available'
               CHECK (status IN ('available','occupied','reserved','dirty','blocked')),
    qr_token   text UNIQUE NOT NULL,            -- per-table secret in QR URL
    UNIQUE (branch_id, label)
);

-- Anonymous guest session, minted when a table QR is scanned (CUS-01)
CREATE TABLE guest_sessions (
    id          uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id   uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    table_id    uuid REFERENCES restaurant_tables(id) ON DELETE SET NULL,
    token       text UNIQUE NOT NULL,       -- signed, table-scoped
    locale      text NOT NULL DEFAULT 'en',
    created_at  timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 4. MENU (org catalog) + BRANCH OVERRIDES (MGT-10, MGT-16, CUS-02, CUS-12)
-- ---------------------------------------------------------------------------
CREATE TABLE menu_categories (
    id        uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    parent_id uuid REFERENCES menu_categories(id) ON DELETE CASCADE,
    name_i18n jsonb NOT NULL,               -- {"en":"Starters","bn":"স্টার্টার"}
    sort      int NOT NULL DEFAULT 0,
    is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE menu_items (
    id             uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    category_id    uuid NOT NULL REFERENCES menu_categories(id),
    slug           citext NOT NULL,
    name_i18n      jsonb NOT NULL,
    description_i18n jsonb NOT NULL DEFAULT '{}',
    image_url      text,
    base_price     NUMERIC(12,2) NOT NULL CHECK (base_price >= 0),
    dietary_tags   text[] NOT NULL DEFAULT '{}',   -- vegetarian|vegan|halal|gluten-free...
    allergens      text[] NOT NULL DEFAULT '{}',   -- milk|eggs|peanuts|fish|shellfish...
    prep_station   text NOT NULL DEFAULT 'expo'    -- KDS routing target (OPS-03)
                   CHECK (prep_station IN ('grill','fry','cold','bar','pastry','expo')),
    prep_minutes   int NOT NULL DEFAULT 10,
    is_active      boolean NOT NULL DEFAULT true,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, slug)
);

CREATE TABLE modifier_groups (
    id         uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name_i18n  jsonb NOT NULL,
    min_select int NOT NULL DEFAULT 0,
    max_select int NOT NULL DEFAULT 1,
    is_required boolean NOT NULL DEFAULT false
);

CREATE TABLE modifiers (
    id          uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    group_id    uuid NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
    name_i18n   jsonb NOT NULL,
    price_delta NUMERIC(12,2) NOT NULL DEFAULT 0,
    is_default  boolean NOT NULL DEFAULT false,
    sort        int NOT NULL DEFAULT 0
);

CREATE TABLE menu_item_modifier_groups (
    menu_item_id  uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
    group_id      uuid NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
    sort          int NOT NULL DEFAULT 0,
    PRIMARY KEY (menu_item_id, group_id)
);

-- Per-branch pricing / availability / visibility (86-ing lives here)
CREATE TABLE branch_menu_overrides (
    branch_id      uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    menu_item_id   uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
    price_override NUMERIC(12,2),
    is_available   boolean NOT NULL DEFAULT true,      -- false = 86'd
    is_hidden      boolean NOT NULL DEFAULT false,
    available_count int,                               -- null = uncounted, else countdown to 0 → auto-86
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (branch_id, menu_item_id)
);

-- ---------------------------------------------------------------------------
-- 5. INVENTORY, RECIPES, PROCUREMENT (MGT-02, MGT-03, MGT-08)
-- ---------------------------------------------------------------------------
CREATE TABLE suppliers (
    id      uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name    text NOT NULL,
    contact jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE ingredients (
    id            uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    supplier_id   uuid REFERENCES suppliers(id) ON DELETE SET NULL,
    name          text NOT NULL,
    unit          text NOT NULL,                     -- kg | l | pcs
    cost_per_unit NUMERIC(12,4) NOT NULL DEFAULT 0,
    is_active     boolean NOT NULL DEFAULT true
);

CREATE TABLE recipes (
    id            uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    menu_item_id  uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
    yield_portions int NOT NULL DEFAULT 1,
    is_current    boolean NOT NULL DEFAULT true
);
-- one current recipe per item (partial unique; not expressible as a table constraint)
CREATE UNIQUE INDEX idx_recipes_current_item ON recipes (menu_item_id) WHERE is_current;

CREATE TABLE recipe_items (
    recipe_id    uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    ingredient_id uuid NOT NULL REFERENCES ingredients(id),
    qty_per_portion NUMERIC(12,4) NOT NULL CHECK (qty_per_portion > 0),
    PRIMARY KEY (recipe_id, ingredient_id)
);

CREATE TABLE branch_inventory (
    branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    ingredient_id uuid NOT NULL REFERENCES ingredients(id),
    qty_on_hand   NUMERIC(12,3) NOT NULL DEFAULT 0,
    reorder_level NUMERIC(12,3) NOT NULL DEFAULT 0,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (branch_id, ingredient_id)
);

CREATE TABLE inventory_movements (           -- append-only ledger
    id            bigserial PRIMARY KEY,
    branch_id     uuid NOT NULL REFERENCES branches(id),
    ingredient_id uuid NOT NULL REFERENCES ingredients(id),
    delta         NUMERIC(12,3) NOT NULL,
    movement_type text NOT NULL CHECK (movement_type IN ('purchase','sale','waste','adjustment','transfer')),
    reference     jsonb NOT NULL DEFAULT '{}',       -- {order_id} | {po_id} | {reason}
    occurred_at   timestamptz NOT NULL DEFAULT now(),
    staff_id      uuid REFERENCES staff_users(id)
) WITH (fillfactor = 90);
CREATE INDEX idx_inv_mov_branch_ing ON inventory_movements (branch_id, ingredient_id, occurred_at DESC);

CREATE TABLE purchase_orders (
    id          uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id   uuid NOT NULL REFERENCES branches(id),
    supplier_id uuid NOT NULL REFERENCES suppliers(id),
    status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','received','cancelled')),
    total       NUMERIC(12,2) NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    received_at timestamptz
);

CREATE TABLE purchase_order_items (
    id            uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    po_id         uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    ingredient_id uuid NOT NULL REFERENCES ingredients(id),
    qty_ordered   NUMERIC(12,3) NOT NULL,
    qty_received  NUMERIC(12,3) NOT NULL DEFAULT 0,
    unit_cost     NUMERIC(12,4) NOT NULL
);

-- ---------------------------------------------------------------------------
-- 6. GUEST CRM, RESERVATIONS, LOYALTY (MGT-05, MGT-11, MGT-12)
-- ---------------------------------------------------------------------------
CREATE TABLE guests (
    id           uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email        citext,
    phone        text,
    full_name    text,
    segment      text NOT NULL DEFAULT 'new' CHECK (segment IN ('new','regular','lapsed','vip')),
    total_visits int NOT NULL DEFAULT 0,
    total_spend  NUMERIC(12,2) NOT NULL DEFAULT 0,
    last_visit_at timestamptz,
    notes        text,
    consent_contact boolean NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, email),
    UNIQUE (org_id, phone)
);

CREATE TABLE reservations (
    id          uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id   uuid NOT NULL REFERENCES branches(id),
    guest_id    uuid REFERENCES guests(id) ON DELETE SET NULL,
    table_id    uuid REFERENCES restaurant_tables(id),       -- assigned on confirm
    party_size  int NOT NULL,
    slot        timestamptz NOT NULL,
    status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','seated','no_show','cancelled')),
    source      text NOT NULL DEFAULT 'qr' CHECK (source IN ('qr','phone','whatsapp','walk_in')),
    created_at  timestamptz NOT NULL DEFAULT now()
);
-- MGT-05: only live reservations hold a slot; unassigned tables never conflict and
-- a cancelled/no-show row must not block re-booking.
CREATE UNIQUE INDEX idx_reservations_table_slot ON reservations (branch_id, table_id, slot)
    WHERE status IN ('pending','confirmed') AND table_id IS NOT NULL;

CREATE TABLE loyalty_accounts (
    org_id   uuid NOT NULL REFERENCES organizations(id),
    guest_id uuid NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
    points   int NOT NULL DEFAULT 0,
    tier     text NOT NULL DEFAULT 'bronze' CHECK (tier IN ('bronze','silver','gold')),
    PRIMARY KEY (org_id, guest_id)           -- one account per org, not per guest (MGT-12, ADR-004)
);

CREATE TABLE loyalty_transactions (          -- points ledger; balance is derived
    id          bigserial PRIMARY KEY,
    org_id      uuid NOT NULL REFERENCES organizations(id),
    account_id  uuid NOT NULL,
    delta       int NOT NULL,
    reason      text NOT NULL,               -- order_placed | redeemed | adjusted | expired
    order_id    uuid,                        -- FK added after orders (deferred, see §7)
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fk_loyalty_transactions_account
        FOREIGN KEY (org_id, account_id) REFERENCES loyalty_accounts(org_id, guest_id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- 7. ORDERS (CUS-01/04/12, OPS-01/04/05) — one pipeline, three channels
-- ---------------------------------------------------------------------------
CREATE TABLE orders (
    id              uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id       uuid NOT NULL REFERENCES branches(id),
    table_id        uuid REFERENCES restaurant_tables(id),
    guest_session_id uuid REFERENCES guest_sessions(id) ON DELETE SET NULL,
    guest_id        uuid REFERENCES guests(id) ON DELETE SET NULL,   -- set when identified
    order_no        text NOT NULL,           -- human-readable, per-branch daily sequence
    business_date   date NOT NULL DEFAULT CURRENT_DATE,  -- branch-local day of the sequence (ADR-008)
    channel         text NOT NULL CHECK (channel IN ('qr','waiter','voice')),
    status          text NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','placed','fired','partially_ready','ready','served','closed','voided','unpaid')),
    subtotal        NUMERIC(12,2) NOT NULL DEFAULT 0,
    tax_amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
    service_charge  NUMERIC(12,2) NOT NULL DEFAULT 0,
    discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
    total           NUMERIC(12,2) NOT NULL DEFAULT 0,
    currency        char(3) NOT NULL DEFAULT 'BDT',
    allergy_flags   text[] NOT NULL DEFAULT '{}',      -- CUS-08 → printed on KOT (UI-23)
    server_staff_id uuid REFERENCES staff_users(id),   -- waiter who owns the table
    placed_at       timestamptz,
    fired_at        timestamptz,
    closed_at       timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_branch_status ON orders (branch_id, status) WHERE status NOT IN ('closed','voided');
-- ADR-008: the daily sequence restarts on the branch's local day, so the day is part of the key.
CREATE UNIQUE INDEX idx_orders_business_day ON orders (branch_id, business_date, order_no);

CREATE TABLE order_items (
    id                 uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    order_id           uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id       uuid NOT NULL REFERENCES menu_items(id),
    line_no            int NOT NULL,
    name_snapshot      text NOT NULL,                 -- i18n snapshot at order time
    unit_price_snapshot NUMERIC(12,2) NOT NULL,
    qty                int NOT NULL CHECK (qty > 0),
    status             text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','fired','preparing','ready','served','voided')),
    station            text NOT NULL DEFAULT 'expo',  -- denormalized KDS routing (frozen at fire)
    notes              text,                          -- "extra spicy", "no onion"
    allergy_callout    text,                          -- high-contrast KDS callout (UI-23)
    void_reason        text,
    created_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (order_id, line_no)
);
CREATE INDEX idx_order_items_routing ON order_items (order_id, station, status);

CREATE TABLE order_item_modifiers (
    order_item_id     uuid NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    modifier_id       uuid NOT NULL REFERENCES modifiers(id),
    name_snapshot     text NOT NULL,
    price_delta_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0,
    PRIMARY KEY (order_item_id, modifier_id)
);

CREATE TABLE order_events (                  -- append-only order timeline (CUS-06, audit)
    id         bigserial PRIMARY KEY,
    order_id   uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event_type text NOT NULL,                -- placed | fired | item_added | item_voided | bumped | ready | payment_captured...
    actor_type text NOT NULL CHECK (actor_type IN ('guest','staff','system','voice_agent')),
    actor_id   text,                         -- staff uuid | guest_session uuid | 'system'
    payload    jsonb NOT NULL DEFAULT '{}',
    occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_events_order ON order_events (order_id);
CREATE INDEX idx_order_events_at ON order_events USING brin (occurred_at);

-- Deferred FK (orders is created below in this section's numbering)
ALTER TABLE loyalty_transactions
    ADD CONSTRAINT fk_loyalty_tx_order FOREIGN KEY (order_id) REFERENCES orders(id);

CREATE TABLE manager_approvals (             -- OPS-04: void/comp approvals at the table
    id           uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id    uuid NOT NULL REFERENCES branches(id),
    order_id     uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    requested_by uuid NOT NULL REFERENCES staff_users(id),
    approved_by  uuid REFERENCES staff_users(id),
    action       text NOT NULL CHECK (action IN ('void_item','comp_item','void_order','discount','reprint')),
    payload      jsonb NOT NULL DEFAULT '{}',
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    decided_at   timestamptz
);

CREATE TABLE human_help_requests (           -- CUS-09 "Ask for a Human"
    id             uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id      uuid NOT NULL REFERENCES branches(id),
    table_id       uuid NOT NULL REFERENCES restaurant_tables(id),
    order_id       uuid REFERENCES orders(id) ON DELETE SET NULL,
    reason         text,
    status         text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','acknowledged','resolved')),
    requested_at   timestamptz NOT NULL DEFAULT now(),
    acknowledged_by uuid REFERENCES staff_users(id)
);

-- ---------------------------------------------------------------------------
-- 8. PAYMENTS & BILL SPLIT (CUS-04, TEC-03) - no PAN storage (ADR-007)
-- ---------------------------------------------------------------------------
-- Merchant-owned payment QR codes (no gateway): the guest scans the restaurant's
-- bKash/Nagad/bank QR and staff confirms receipt (A.2, CUS-04).
CREATE TABLE branch_payment_methods (
    id             uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id      uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    label          text NOT NULL,                    -- "bKash", "Nagad", "City Bank"
    account_name   text,
    account_number text,
    note           text,                             -- instructions shown to the guest
    qr_image       text NOT NULL,                    -- data URL, <= 96 KB
    is_active      boolean NOT NULL DEFAULT true,
    sort           int NOT NULL DEFAULT 0,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_branch_payment_methods_branch ON branch_payment_methods (branch_id, sort);

CREATE TABLE payments (
    id           uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    order_id     uuid NOT NULL REFERENCES orders(id),
    branch_id    uuid NOT NULL REFERENCES branches(id),
    provider     text NOT NULL,               -- stripe | razorpay | cash
    provider_ref text,                        -- gateway payment_intent id
    method       text NOT NULL CHECK (method IN ('card','upi_qr','wallet','cash')),
    amount       NUMERIC(12,2) NOT NULL,
    tip_amount   NUMERIC(12,2) NOT NULL DEFAULT 0,
    status       text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','authorized','captured','failed','refunded')),
    receipt_url  text,
    customer_reference text,                  -- QR claim: guest-supplied txn id/note
    claimed_at   timestamptz,                 -- when the guest said "I paid"
    captured_at  timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, provider_ref)
);

CREATE TABLE bill_splits (                   -- per-guest portions of one order
    id         uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    order_id   uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    label      text NOT NULL,                -- "Guest 1", "Sabu's phone"
    share_amount NUMERIC(12,2) NOT NULL,
    payment_id uuid REFERENCES payments(id),
    status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed'))
);

CREATE TABLE webhook_events (                -- idempotent provider webhook intake (ADR-007)
    provider     text NOT NULL,
    event_id     text NOT NULL,
    payload      jsonb NOT NULL,
    status       text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','processed','failed')),
    attempts     int NOT NULL DEFAULT 0,
    last_error   text,
    received_at  timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    PRIMARY KEY (provider, event_id)
);

-- ---------------------------------------------------------------------------
-- 9. STAFFING: SHIFTS, TIME CLOCK, SCHEDULING, TIPS (MGT-06, MGT-07, OPS-08)
-- ---------------------------------------------------------------------------
CREATE TABLE shifts (
    id            uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id     uuid NOT NULL REFERENCES branches(id),
    staff_id      uuid NOT NULL REFERENCES staff_users(id),
    opened_at     timestamptz NOT NULL DEFAULT now(),
    closed_at     timestamptz,
    opening_float NUMERIC(12,2) NOT NULL DEFAULT 0,
    counted_cash  NUMERIC(12,2),
    expected_cash NUMERIC(12,2),             -- computed at close
    cash_variance NUMERIC(12,2),
    status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed'))
);

CREATE TABLE time_entries (
    id        uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    staff_id  uuid NOT NULL REFERENCES staff_users(id),
    branch_id uuid NOT NULL REFERENCES branches(id),
    clock_in  timestamptz NOT NULL,
    clock_out timestamptz
);

CREATE TABLE schedules (
    id        uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    staff_id  uuid NOT NULL REFERENCES staff_users(id),
    work_date date NOT NULL,
    start_at  time NOT NULL,
    end_at    time NOT NULL,
    role_id   uuid REFERENCES roles(id),
    UNIQUE (branch_id, staff_id, work_date)
);

CREATE TABLE tip_pool_entries (              -- MGT-07 tip distribution ledger
    id        uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    shift_id  uuid NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    staff_id  uuid NOT NULL REFERENCES staff_users(id),
    amount    NUMERIC(12,2) NOT NULL
);

-- ---------------------------------------------------------------------------
-- 10. VOICE SESSIONS (TEC-07, MGT-18) — transcripts only, audio never persisted
-- ---------------------------------------------------------------------------
CREATE TABLE voice_sessions (
    id                uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id         uuid NOT NULL REFERENCES branches(id),
    table_id          uuid REFERENCES restaurant_tables(id),
    guest_session_id  uuid REFERENCES guest_sessions(id) ON DELETE SET NULL,
    locale            text NOT NULL,
    outcome           text CHECK (outcome IN ('converted','abandoned','handoff','error')),
    turn_count        int NOT NULL DEFAULT 0,
    stt_confidence_avg NUMERIC(4,3),
    total_latency_ms  int,
    started_at        timestamptz NOT NULL DEFAULT now(),
    ended_at          timestamptz,
    consent_recording boolean NOT NULL DEFAULT false
);

CREATE TABLE voice_turns (
    id          bigserial PRIMARY KEY,
    session_id  uuid NOT NULL REFERENCES voice_sessions(id) ON DELETE CASCADE,
    turn_idx    int NOT NULL,
    role        text NOT NULL CHECK (role IN ('guest','agent')),
    text        text NOT NULL,
    intent      text,
    tool_calls  jsonb NOT NULL DEFAULT '[]',
    stt_confidence NUMERIC(4,3),
    latency_ms  jsonb NOT NULL DEFAULT '{}',  -- {"stt":300,"llm":500,"tts":280}
    occurred_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (session_id, turn_idx)
);

-- ---------------------------------------------------------------------------
-- 11. PLATFORM: OUTBOX, AUDIT (TEC-08, TEC-09)
-- ---------------------------------------------------------------------------
CREATE TABLE reviews (                      -- MGT-13 / UI-38: post-visit inbox + recovery
    id            uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    order_id      uuid REFERENCES orders(id) ON DELETE SET NULL,
    guest_id      uuid REFERENCES guests(id) ON DELETE SET NULL,
    rating        int NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment       text,
    channel       text NOT NULL DEFAULT 'in_app'
                  CHECK (channel IN ('in_app','google','yelp','tripadvisor')),
    status        text NOT NULL DEFAULT 'new'
                  CHECK (status IN ('new','replied','recovered','closed')),
    recovery_note text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_reviews_order ON reviews(order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_reviews_branch_created ON reviews(branch_id, created_at DESC);

CREATE TABLE org_settings (                 -- SCR-17: typed settings behind /a/settings
    org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    key        text NOT NULL,
    value      jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, key)
);

CREATE TABLE outbox_events (                 -- transactional outbox (ADR-003)
    id             bigserial PRIMARY KEY,
    branch_id      uuid,
    aggregate_type text NOT NULL,             -- order | menu_item | table | payment ...
    aggregate_id   text NOT NULL,
    event_type     text NOT NULL,             -- e.g. order.placed (see event catalog)
    payload        jsonb NOT NULL,
    occurred_at    timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz
);
CREATE INDEX idx_outbox_pending ON outbox_events (id) WHERE published_at IS NULL;
CREATE INDEX idx_outbox_occurred ON outbox_events (occurred_at);   -- retention prune (Phase 3)

CREATE TABLE audit_logs (                     -- append-only, admin/staff mutations (TEC-09)
    id         bigserial PRIMARY KEY,
    org_id     uuid NOT NULL,
    branch_id  uuid,
    actor_id   uuid REFERENCES staff_users(id),
    actor_role text,
    action     text NOT NULL,                 -- 'menu_item.updated', 'order.voided'...
    entity     text NOT NULL,
    entity_id  text,
    before     jsonb,
    after      jsonb,
    ip         inet,
    occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_entity ON audit_logs (org_id, entity, entity_id);
CREATE INDEX idx_audit_at ON audit_logs USING brin (occurred_at);

-- ---------------------------------------------------------------------------
-- 12. ROW-LEVEL SECURITY (ADR-004)
-- The runtime role sets, per request/transaction:
--   SET LOCAL rms.org_id = '<uuid>';
--   SET LOCAL rms.branch_ids = '<uuid>,<uuid>';
-- Policies are deny-by-default when the setting is absent.
-- The app role (rms_app) is not the table owner and has no BYPASSRLS.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION rms_current_org_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$
    SELECT NULLIF(current_setting('rms.org_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION rms_current_branch_ids() RETURNS uuid[]
LANGUAGE sql STABLE
AS $$
    SELECT COALESCE(
        string_to_array(NULLIF(current_setting('rms.branch_ids', true), ''), ',')::uuid[],
        ARRAY[]::uuid[]
    )
$$;

-- --- Org-scoped tables ------------------------------------------------------
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY organizations_tenant_scope ON organizations
    USING (id = rms_current_org_id())
    WITH CHECK (id = rms_current_org_id());

ALTER TABLE branches ENABLE ROW LEVEL SECURITY;
CREATE POLICY branches_tenant_scope ON branches
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE staff_users ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_users_tenant_scope ON staff_users
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY roles_tenant_scope ON roles
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE menu_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_categories_tenant_scope ON menu_categories
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_items_tenant_scope ON menu_items
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE modifier_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY modifier_groups_tenant_scope ON modifier_groups
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
CREATE POLICY suppliers_tenant_scope ON suppliers
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE ingredients ENABLE ROW LEVEL SECURITY;
CREATE POLICY ingredients_tenant_scope ON ingredients
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE recipes ENABLE ROW LEVEL SECURITY;
CREATE POLICY recipes_tenant_scope ON recipes
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE guests ENABLE ROW LEVEL SECURITY;
CREATE POLICY guests_tenant_scope ON guests
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE loyalty_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY loyalty_accounts_tenant_scope ON loyalty_accounts
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_tenant_scope ON audit_logs
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE org_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_settings_tenant_scope ON org_settings
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY reviews_tenant_scope ON reviews
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

-- --- Branch-scoped tables ---------------------------------------------------
ALTER TABLE floor_zones ENABLE ROW LEVEL SECURITY;
CREATE POLICY floor_zones_tenant_scope ON floor_zones
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE restaurant_tables ENABLE ROW LEVEL SECURITY;
CREATE POLICY restaurant_tables_tenant_scope ON restaurant_tables
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE guest_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY guest_sessions_tenant_scope ON guest_sessions
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE branch_menu_overrides ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_menu_overrides_tenant_scope ON branch_menu_overrides
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE branch_payment_methods ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_payment_methods_tenant_scope ON branch_payment_methods
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE branch_inventory ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_inventory_tenant_scope ON branch_inventory
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY inventory_movements_tenant_scope ON inventory_movements
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY purchase_orders_tenant_scope ON purchase_orders
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;
CREATE POLICY reservations_tenant_scope ON reservations
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY orders_tenant_scope ON orders
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE manager_approvals ENABLE ROW LEVEL SECURITY;
CREATE POLICY manager_approvals_tenant_scope ON manager_approvals
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE human_help_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY human_help_requests_tenant_scope ON human_help_requests
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY payments_tenant_scope ON payments
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE shifts ENABLE ROW LEVEL SECURITY;
CREATE POLICY shifts_tenant_scope ON shifts
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE time_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY time_entries_tenant_scope ON time_entries
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE schedules ENABLE ROW LEVEL SECURITY;
CREATE POLICY schedules_tenant_scope ON schedules
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE voice_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY voice_sessions_tenant_scope ON voice_sessions
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

ALTER TABLE staff_branch_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_branch_roles_tenant_scope ON staff_branch_roles
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));

-- --- Derived tables: scope through their owning aggregate -------------------
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY role_permissions_tenant_scope ON role_permissions
    USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id))
    WITH CHECK (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id));

ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY refresh_tokens_tenant_scope ON refresh_tokens
    USING (EXISTS (SELECT 1 FROM staff_users s WHERE s.id = refresh_tokens.staff_id))
    WITH CHECK (EXISTS (SELECT 1 FROM staff_users s WHERE s.id = refresh_tokens.staff_id));

ALTER TABLE menu_item_modifier_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_item_modifier_groups_tenant_scope ON menu_item_modifier_groups
    USING (EXISTS (SELECT 1 FROM menu_items mi WHERE mi.id = menu_item_modifier_groups.menu_item_id))
    WITH CHECK (EXISTS (SELECT 1 FROM menu_items mi WHERE mi.id = menu_item_modifier_groups.menu_item_id));

ALTER TABLE recipe_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY recipe_items_tenant_scope ON recipe_items
    USING (EXISTS (SELECT 1 FROM recipes r WHERE r.id = recipe_items.recipe_id))
    WITH CHECK (EXISTS (SELECT 1 FROM recipes r WHERE r.id = recipe_items.recipe_id));

ALTER TABLE purchase_order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY purchase_order_items_tenant_scope ON purchase_order_items
    USING (EXISTS (SELECT 1 FROM purchase_orders po WHERE po.id = purchase_order_items.po_id))
    WITH CHECK (EXISTS (SELECT 1 FROM purchase_orders po WHERE po.id = purchase_order_items.po_id));

ALTER TABLE loyalty_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY loyalty_transactions_tenant_scope ON loyalty_transactions
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_items_tenant_scope ON order_items
    USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_items.order_id))
    WITH CHECK (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_items.order_id));

ALTER TABLE order_item_modifiers ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_item_modifiers_tenant_scope ON order_item_modifiers
    USING (EXISTS (SELECT 1 FROM order_items oi WHERE oi.id = order_item_modifiers.order_item_id))
    WITH CHECK (EXISTS (SELECT 1 FROM order_items oi WHERE oi.id = order_item_modifiers.order_item_id));

ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_events_tenant_scope ON order_events
    USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_events.order_id))
    WITH CHECK (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_events.order_id));

ALTER TABLE bill_splits ENABLE ROW LEVEL SECURITY;
CREATE POLICY bill_splits_tenant_scope ON bill_splits
    USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = bill_splits.order_id))
    WITH CHECK (EXISTS (SELECT 1 FROM orders o WHERE o.id = bill_splits.order_id));

ALTER TABLE tip_pool_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY tip_pool_entries_tenant_scope ON tip_pool_entries
    USING (EXISTS (SELECT 1 FROM shifts s WHERE s.id = tip_pool_entries.shift_id))
    WITH CHECK (EXISTS (SELECT 1 FROM shifts s WHERE s.id = tip_pool_entries.shift_id));

ALTER TABLE voice_turns ENABLE ROW LEVEL SECURITY;
CREATE POLICY voice_turns_tenant_scope ON voice_turns
    USING (EXISTS (SELECT 1 FROM voice_sessions vs WHERE vs.id = voice_turns.session_id))
    WITH CHECK (EXISTS (SELECT 1 FROM voice_sessions vs WHERE vs.id = voice_turns.session_id));

-- Exceptions (service-owned, no branch/org column):
--   permissions     — global read-only catalog; writes are migrations only.
--   webhook_events  — provider intake, reachable only from the api webhook role.
--   outbox_events   — relay reads across branches; reachable only from api/worker.

-- ---------------------------------------------------------------------------
-- 13. GUEST-FACING READ MODEL (CUS-01/02/10)
-- SECURITY DEFINER, bounded surface: one active branch + one table QR token.
-- Bypasses RLS deliberately; never expose this to an authenticated staff token.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION guest_menu(
    p_branch_code citext,
    p_table_code text,
    p_locale text DEFAULT 'en'
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH active AS (
        SELECT b.id AS branch_id,
               b.org_id,
               b.code,
               b.name,
               b.locale,
               b.menu_version,
               o.currency,
               o.timezone,
               t.id AS table_id,
               t.label
        FROM branches b
        JOIN organizations o ON o.id = b.org_id
        JOIN restaurant_tables t ON t.branch_id = b.id AND t.qr_token = p_table_code
        WHERE b.code = p_branch_code
          AND b.is_active
    )
    SELECT jsonb_build_object(
        'branch', jsonb_build_object(
            'id', a.branch_id,
            'code', a.code,
            'name', a.name,
            'locale', a.locale,
            'currency', a.currency,
            'timezone', a.timezone,
            'menu_version', a.menu_version
        ),
        'table', jsonb_build_object('id', a.table_id, 'label', a.label),
        'categories', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', c.id,
                'name', COALESCE(c.name_i18n->>p_locale, c.name_i18n->>'en'),
                'parent_id', c.parent_id,
                'sort', c.sort
            ) ORDER BY c.sort)
            FROM menu_categories c
            WHERE c.org_id = a.org_id AND c.is_active
        ), '[]'::jsonb),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', mi.id,
                'category_id', mi.category_id,
                'slug', mi.slug,
                'name', COALESCE(mi.name_i18n->>p_locale, mi.name_i18n->>'en'),
                'description', COALESCE(mi.description_i18n->>p_locale, mi.description_i18n->>'en', ''),
                'image_url', mi.image_url,
                'price', COALESCE(o.price_override, mi.base_price)::text,
                'dietary_tags', mi.dietary_tags,
                'allergens', mi.allergens,
                'prep_station', mi.prep_station,
                'is_available', COALESCE(o.is_available, true) AND COALESCE(o.is_hidden, false) = false
            ) ORDER BY mi.name_i18n->>'en')
            FROM menu_items mi
            LEFT JOIN branch_menu_overrides o
                ON o.branch_id = a.branch_id AND o.menu_item_id = mi.id
            WHERE mi.org_id = a.org_id
              AND mi.is_active
              AND COALESCE(o.is_available, true)
              AND COALESCE(o.is_hidden, false) = false
              AND (o.available_count IS NULL OR o.available_count > 0)
        ), '[]'::jsonb)
    )
    FROM active a
$$;

-- --- Phase 2 session lookups (SECURITY DEFINER) ------------------------------
-- Login and QR bootstrap run before tenant context exists, so RLS returns no rows.
CREATE OR REPLACE FUNCTION rms_guest_session_lookup(p_qr_token text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'org_id', b.org_id,
        'branch_id', b.id,
        'branch_code', b.code,
        'branch_name', b.name,
        'locale', b.locale,
        'currency', o.currency,
        'timezone', o.timezone,
        'menu_version', b.menu_version,
        'table_id', t.id,
        'table_label', t.label,
        'table_status', t.status
    )
    FROM restaurant_tables t
    JOIN branches b ON b.id = t.branch_id AND b.is_active
    JOIN organizations o ON o.id = b.org_id
    WHERE t.qr_token = p_qr_token
$$;

CREATE OR REPLACE FUNCTION rms_auth_lookup(p_email citext)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'staff_id', s.id,
        'org_id', s.org_id,
        'password_hash', s.password_hash,
        'is_active', s.is_active,
        'full_name', s.full_name,
        'branch_ids', COALESCE((
            SELECT jsonb_agg(DISTINCT sbr.branch_id)
            FROM staff_branch_roles sbr
            WHERE sbr.staff_id = s.id
        ), '[]'::jsonb),
        'role_keys', COALESCE((
            SELECT jsonb_agg(DISTINCT r.key)
            FROM staff_branch_roles sbr
            JOIN roles r ON r.id = sbr.role_id
            WHERE sbr.staff_id = s.id
        ), '[]'::jsonb),
        'permissions', COALESCE((
            SELECT jsonb_agg(DISTINCT rp.permission_id)
            FROM staff_branch_roles sbr
            JOIN role_permissions rp ON rp.role_id = sbr.role_id
            WHERE sbr.staff_id = s.id
        ), '[]'::jsonb)
    )
    FROM staff_users s
    WHERE s.email = p_email
$$;

CREATE OR REPLACE FUNCTION rms_guest_session_lookup_by_id(p_id uuid)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'session_id', gs.id,
        'org_id', b.org_id,
        'branch_id', b.id,
        'branch_code', b.code,
        'table_id', gs.table_id,
        'table_label', t.label,
        'locale', gs.locale,
        'currency', o.currency,
        'tax_rate', b.tax_rate,
        'service_charge_rate', b.service_charge_rate
    )
    FROM guest_sessions gs
    JOIN branches b ON b.id = gs.branch_id AND b.is_active
    JOIN organizations o ON o.id = b.org_id
    LEFT JOIN restaurant_tables t ON t.id = gs.table_id
    WHERE gs.id = p_id
$$;

-- --- Phase 3 worker + retention helpers --------------------------------------
-- The worker runs as rms_app (no BYPASSRLS) and consumes events that carry only
-- branch_id. It needs the owning org to set `rms.org_id`; this bounded function
-- returns exactly one branch's scope and nothing else (ADR-004).
CREATE OR REPLACE FUNCTION rms_branch_scope(p_branch_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'org_id', b.org_id,
        'branch_id', b.id,
        'locale', b.locale,
        'currency', o.currency,
        'timezone', o.timezone,
        'voice_config', b.voice_config,
        'name', b.name
    )
    FROM branches b
    JOIN organizations o ON o.id = b.org_id
    WHERE b.id = p_branch_id AND b.is_active
$$;

-- Retention jobs are the only cross-tenant deletes. They live behind bounded
-- SECURITY DEFINER functions so the runtime role never needs BYPASSRLS.
CREATE OR REPLACE FUNCTION rms_prune_outbox(p_days int DEFAULT 7)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH deleted AS (
        DELETE FROM outbox_events
        WHERE published_at IS NOT NULL
          AND published_at < now() - make_interval(days => GREATEST(p_days, 1))
        RETURNING 1
    )
    SELECT count(*)::bigint FROM deleted
$$;

CREATE OR REPLACE FUNCTION rms_prune_voice_turns(p_default_days int DEFAULT 30)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH deleted AS (
        DELETE FROM voice_turns vt
        USING voice_sessions vs, branches b
        WHERE vt.session_id = vs.id
          AND vs.branch_id = b.id
          AND vs.consent_recording = false
          AND vt.occurred_at < now() - make_interval(
              days => COALESCE(
                  NULLIF(b.voice_config->>'retention_days', '')::int,
                  GREATEST(p_default_days, 1)
              )
          )
        RETURNING 1
    )
    SELECT count(*)::bigint FROM deleted
$$;

-- LISTEN/NOTIFY fast path for the worker relay (ADR-003). Polling remains the
-- correctness path; the notification only shortens commit → stream latency.
CREATE OR REPLACE FUNCTION rms_notify_outbox()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_notify('rms_outbox', NEW.id::text);
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_outbox_notify ON outbox_events;
CREATE TRIGGER trg_outbox_notify
AFTER INSERT ON outbox_events
FOR EACH ROW EXECUTE FUNCTION rms_notify_outbox();

CREATE OR REPLACE FUNCTION rms_voice_session_lookup(p_session_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'session_id', vs.id,
        'org_id', b.org_id,
        'branch_id', vs.branch_id,
        'guest_session_id', vs.guest_session_id,
        'table_id', vs.table_id,
        'locale', vs.locale,
        'consent_recording', vs.consent_recording,
        'started_at', vs.started_at,
        'ended_at', vs.ended_at,
        'outcome', vs.outcome,
        'turn_count', vs.turn_count
    )
    FROM voice_sessions vs
    JOIN branches b ON b.id = vs.branch_id
    WHERE vs.id = p_session_id
$$;

-- --- Grants for the runtime role (skipped when the role is absent) ----------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app') THEN
        GRANT USAGE ON SCHEMA public TO rms_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rms_app;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_current_org_id() TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_current_branch_ids() TO rms_app;
        GRANT EXECUTE ON FUNCTION guest_menu(citext, text, text) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_guest_session_lookup(text) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_auth_lookup(citext) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_guest_session_lookup_by_id(uuid) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_branch_scope(uuid) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_prune_outbox(int) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_prune_voice_turns(int) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_voice_session_lookup(uuid) TO rms_app;
    END IF;
END
$$;

