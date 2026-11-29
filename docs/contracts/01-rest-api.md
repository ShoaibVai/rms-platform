# 01 — REST API Contracts

Base URLs (via nginx):
- `https://{host}/g` — guest surface (guest session token)
- `https://{host}/s` — staff surface (JWT)
- `https://{host}/a` — admin surface (JWT, role-scoped)
- `https://{host}/i` — internal surface (service token: voice-gateway, worker)

Conventions: JSON only; errors use RFC 9457 problem+json; all mutating guest/staff endpoints accept `Idempotency-Key` (stored 24 h, replayed responses are identical); pagination via `?cursor=&limit=`; money as decimal strings.

## 1. Guest endpoints (`/g`, auth: `Authorization: Bearer <guest-token>` from QR bootstrap)

### Bootstrap
| Method | Path | Purpose |
|---|---|---|
| POST | `/g/session` | Body `{ qr_token }` → `{ session_token, branch, table, locale }`. Mints guest session (CUS-01). |
| GET | `/g/menu?locale=bn` | Effective menu (org ⨝ overrides, in-stock only). `ETag: "menu:v42"` cached by PWA. |
| GET | `/g/menu/items/{id}` | Item detail + modifier groups + allergens (CUS-10/12). |
| GET | `/g/menu/suggestions?kind=popular` | Top items for quick replies (CUS-14). |

### Ordering
```http
POST /g/orders
Idempotency-Key: 6f1c9b2e-...
{ "items": [
    { "menu_item_id": "uuid", "qty": 2,
      "modifier_ids": ["uuid-spicy-hot", "uuid-raita"],
      "notes": "one without onion" } ],
  "allergy_flags": ["peanuts"] }
```
`201` → `{ "order": { "id", "order_no", "status": "placed", "estimated_prep_min": 18, "total": "1120.00" }, "order_events_cursor": 481500 }`. Availability validated server-side; a sold-out item returns `409` with `suggestions[]` (UI-18 behavior).

| Method | Path | Purpose |
|---|---|---|
| GET | `/g/orders/{id}` | Order + items + status timeline (CUS-06). |
| POST | `/g/orders/{id}/items` | Add items pre-close (same body as create). |
| DELETE | `/g/orders/{id}/items/{lineId}` | Remove own line while `pending`. |
| POST | `/g/human-help` | `{ reason? }` → floor staff alert + WS ack (CUS-09). |

### Durable cart (ADR-013, UI-10/13/16)

The pre-order draft is a Postgres row set (`cart_drafts` / `cart_items` /
`cart_item_modifiers`), not a Redis key: a tap and a voice tool mutate the same cart,
every mutation bumps `version` and writes a `cart.updated` event in the same
transaction. The guest session **always comes from the token** — no body or query
carries `guest_session_id`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/g/cart` | Current `Cart` (`cart_id`, `table_id`, `version`, `status`, `items[]`, `totals`, `filters`). Empty cart ⇒ `cart_id: null`, `version: 0`. |
| POST | `/g/cart/items` | `{ line_id?, menu_item_id, qty, modifier_ids?, notes? }` → `201` + full cart. Price/availability come from `MenuService.resolveForOrder`; identical taps merge. |
| PATCH | `/g/cart/items/{lineId}` | `{ qty?, notes?, cart_version? }` → `200` + full cart. `cart_version` is the stale-write guard. |
| DELETE | `/g/cart/items/{lineId}` | → `200` + full cart. |
| POST | `/g/cart/filters` | `{ allergens: string[] }` — UI-13 chips replace the whole set, persisted on `cart_drafts.allergy_flags`, re-stamped on every line and on the order (kitchen callout, UI-23). `POST` matches the existing `/i/cart/filters`. |
| POST | `/g/cart/checkout` | `{ cart_version }` → `201` + `createOrderResponseSchema`. `409 stale-cart` when the version moved (body carries `current_cart` + `current_version`); `409 sold-out` when a line was 86'd (carries `suggestions[]` + `sold_out_line_ids[]`). The draft is drained and marked `converted`; an offline replay must reuse its `Idempotency-Key` — a second submit without one is `409 cart-not-open`. |

`Cart` shape (zod: `cartSchema` in `packages/shared-types/src/rest-internal.ts`):

```json
{ "guest_session_id": "uuid", "cart_id": "uuid", "table_id": "uuid",
  "version": 3, "status": "open",
  "items": [ { "line_id": "uuid", "menu_item_id": "uuid", "name": "Beef Biryani",
               "qty": 2, "unit_price": "480.00", "modifiers": [], "notes": null } ],
  "totals": { "subtotal": "1000.00", "tax": "50.00", "service_charge": "100.00",
              "discount": "0.00", "total": "1150.00" },
  "filters": { "allergens": ["peanuts"] } }
```

### Guest agent (CUS-11…14, UI-11/16)

| Method | Path | Purpose |
|---|---|---|
| GET | `/g/agent/quick-replies?locale=bn` | `{ replies: [{ id, label, menu_item_id, price }] }` from `MenuService.getSuggestions` — the UI-11 chips. |
| POST | `/g/agent/turns` | Text fallback (UI-16): `voiceTurnRequestSchema` body → `{ session_id, turn_idx }`. Appends to the guest's **active** `voice_sessions` row (created by the WS bridge, `POST /i/voice/sessions`). No active session ⇒ `409 voice-session-required`; the endpoint never creates one, so funnel analytics stay truthful. |

### Payment (CUS-04)
| Method | Path | Purpose |
|---|---|---|
| POST | `/g/orders/{id}/pay/init` | `{ method: "upi_qr" \| "card" \| "wallet", split? }` → `{ payment_id, gateway_session_url, qr_payload }` — hosted checkout only (ADR-007). |
| POST | `/g/orders/{id}/pay/split` | `{ parts: [{ label, amount, item_line_ids[] }] }` → per-part `payment_id`s. |
| POST | `/g/orders/{id}/pay/cash-claim` | Marks table as awaiting staff cash collection (offline fallback). |
| POST | `/g/orders/{id}/tip` | Tip on captured payment → tip pool (MGT-07). |
| GET | `/g/orders/{id}/receipt` | JSON receipt + `receipt_url` (PDF in object storage) (CUS-05). |
| GET | `/g/orders/{id}/pay/options` | Active merchant QR methods + outstanding amount (ADR-009, CUS-04). |
| POST | `/g/orders/{id}/pay/qr-claim` | `{ method_id, amount?, tip_amount?, customer_reference? }` → pending claim a waiter confirms (ADR-009). |

### Post-visit (CUS-05, CUS-07)
| Method | Path | Purpose |
|---|---|---|
| GET | `/g/review-token` | One-time link token for review prompt (short TTL, single-use). |
| POST | `/g/orders/{id}/review` | `{ rating: 1..5, comment? }` → one review per closed order (CUS-05, MGT-13). |
| GET | `/g/loyalty?phone=+8801…` | Points + tier lookup, OTP-verified (CUS-07). |
| GET | `/g/branch-info` | WiFi/rewards/games panel from org settings (CUS-03). |

## 2. Staff endpoints (`/s`, auth: JWT, RBAC via permission keys)

### Order taking (OPS-01, 04, 05)
```http
POST /s/orders
{ "table_id": "uuid-tbl", "channel": "waiter",
  "items": [ { "menu_item_id": "uuid", "qty": 1, "modifier_ids": [] } ] }
```

Staff ordering is **not** the guest durable cart (ADR-013): it is server-authoritative
and fires immediately. The client reuses one `Idempotency-Key` per draft, so a retry
after a timeout replays the same order instead of creating a second one.
| Method | Path | Purpose |
|---|---|---|
| GET | `/a/branches/{id}/menu` | Staff order screen reads the effective branch menu (`orders.create`). |
| GET | `/a/branches/{id}/menu/items/{itemId}` | Item + modifier groups for staff order entry (`orders.create`). |
| POST | `/s/orders/{id}/fire` | Fire all `pending` lines → KDS routing + KOT print (OPS-01/09). |
| POST | `/s/orders/{id}/lines/{lineId}/void` | `{ reason }` — needs approval unless caller has `orders.void` (OPS-04). |
| POST | `/s/orders/{id}/lines/{lineId}/comp` | Same flow, `comp` action. |
| GET | `/s/approvals` / `POST /s/approvals/{id}/decide` | Manager approval inbox (OPS-06). |

### KDS (OPS-02, 03)
| Method | Path | Purpose |
|---|---|---|
| GET | `/s/kds/tickets` | Snapshot: active tickets for branch (or `?station=grill`) — WS pushes deltas on top. |
| POST | `/s/kds/lines/{lineId}/bump` | Mark line ready; idempotent; last active line per order → `order.ready` (UI-21). |
| POST | `/s/kds/tickets/{orderId}/recall` | Re-fire recalled items. |
| POST | `/s/kds/tickets/{orderId}/reprint` | `202` → `{ order_id, status: "queued", print_job_id }`. Inserts a `queued` `print_jobs` row and writes `print.requested` in the same transaction (ADR-014); `worker-kot-print` owns every later transition. |

### Floor & tables (MGT-04)
| Method | Path | Purpose |
|---|---|---|
| GET | `/s/floor` | Zones + tables + status + open order refs. |
| PATCH | `/s/tables/{id}` | `{ status }` transitions (available↔dirty↔blocked…). |
| GET | `/s/shifts/current` / `POST /s/shifts/{id}/close` | Shift + cash reconciliation (OPS-08): body `{ counted_cash }` → variance. |
| POST | `/s/orders/{id}/cash-collected` | Staff confirms cash received `{ amount }`; settles the order when fully paid. |
| GET | `/s/payments/pending` | QR claims awaiting verification (ADR-009, A.2). |
| POST | `/s/payments/{paymentId}/decide` | `{ decision: "confirm" \| "reject", amount?, note? }` → capture or reject the claim. |
| GET/POST | `/s/timeclock?branch_id=` | Staff self-service clock in/out (MGT-06); `branch_id` selects the active branch and must be inside the token scope. |

## 3. Admin endpoints (`/a`, JWT ≥ manager; `owner`-only routes marked)

| Group | Representative endpoints |
|---|---|
| Branches (MGT-10) | `GET/POST /a/branches`, `PATCH /a/branches/{id}` (incl. `voice_config`, persona), `GET /a/branches/{id}/switch` (re-scoped token, UI-35) |
| Menu (MGT-16) | `POST /a/menu/items`, `PATCH /a/menu/items/{id}`, `PUT /a/branches/{id}/overrides/{itemId}` (price/86/availability count), `POST /a/menu/publish` (bumps `menu_version`) |
| QR builder (MGT-16, UI-31) | `GET /a/branches/{id}/qr-sheet?format=pdf` - per-table QR print sheet. Each `qr_url` is `{origin}/guest/?table={qrToken}` where `{origin}` is resolved per request (`X-Forwarded-Host`/`X-Forwarded-Proto` → caller `Origin`/`Referer` → request origin), so printed codes follow the hosted domain. `PUBLIC_BASE_URL` is an optional explicit pin for split-domain deployments. |
| Payment QR (CUS-04, ADR-009) | `GET/PUT /a/branches/{id}/payment-methods` - merchant-owned bKash/Nagad/bank QR images |
| Floor plan (MGT-04) | `PUT /a/branches/{id}/floor` — zones + table geometry in one transaction |
| Inventory (MGT-02) | `GET /a/inventory?low=true`, `POST /a/inventory/adjust` (permission `inventory.adjust`), `POST /a/inventory/waste` |
| Recipes (MGT-03) | `PUT /a/recipes/{itemId}` → recalculated plate cost + margin in response (UI-34) |
| Procurement (MGT-08) | `POST /a/pos`, `POST /a/pos/{id}/receive` (goods receipt → `purchase` movements) |
| Reservations (MGT-05) | `GET/POST /a/reservations`, `PATCH /a/reservations/{id}` (status transitions) |
| Staffing (MGT-06) | `PUT /a/schedules`, `GET /a/timeclock`, `POST /a/payroll/run` (owner; integration adapter), `POST /a/staff` (invite: email, name, branch ids + role; returns a one-time temporary password, stores only the argon2 hash; permission `rbac.manage`), `GET /a/staff` |
| CRM & loyalty (MGT-11/12) | `GET /a/guests?segment=vip`, `GET /a/guests/{id}` (profile drawer payload, UI-37), `POST /a/loyalty/rules` |
| Guest data rights (docs/security §5) | `POST /a/guests/{id}/export` → `guestDataExportSchema` (profile, orders + lines, reservations, loyalty ledger, voice transcripts), `POST /a/guests/{id}/delete` → `guestDeleteResponseSchema` (soft-delete + PII purge, anonymized order rows retained). Both audited; export `reports.view.branch`, delete `approvals.decide`. |
| Reports (MGT-09/17/18) | `GET /a/reports/sales?by=item\|hour\|branch`, `GET /a/reports/pnl?date=`, `POST /a/reports/custom` (async → job id + download URL), `GET /a/reports/voice-funnel` (UI-36), `GET /a/reports/insights` (MGT-14) |
| Print ledger (OPS-09, UI-25) | `GET /a/branches/{id}/print-jobs?limit=50` → `{ branch_id, jobs: [{ id, order_id, kind, station, status, attempts, printer_target, requested_by, last_error, created_at, printed_at }] }` (`printJobsResponseSchema`, ADR-014). Permission `kds.bump`: kitchen/expo operators read it, the worker owns the transitions. |
| Reviews (MGT-13) | `GET /a/branches/{id}/reviews`, `PATCH /a/branches/{id}/reviews/{reviewId}` (status + recovery note) |
| Settings (SCR-17) | `GET/PUT /a/settings/{key}`, `GET/PUT /a/rbac/roles/{id}/permissions` (matrix source, UI-32), `GET /a/integrations` |

### 3.1 Guest data rights (GDPR)

- `POST /a/guests/{id}/export` returns the machine-readable dump defined by
  `guestDataExportSchema`: profile, every order with immutable line snapshots,
  reservations, the loyalty ledger, and voice transcripts reachable through the
  guest's orders. `format` is versioned (`rms.guest.export.v1`). Read-only for the
  guest; an `audit_logs` row (`guest.exported`) records who requested it.
- `POST /a/guests/{id}/delete` soft-deletes the guest (`deleted_at`), nulls
  `email`, `phone`, `full_name`, `notes`, resets contact consent, purges order
  line notes/allergy data and voice transcripts, and detaches voice telemetry
  from the session. Order rows, totals and payments are retained for accounting;
  the guest row stays as a pseudonymous anchor. Audited as `guest.deleted`.
  Deleted guests are absent from `GET /a/guests` and `GET /a/guests/{id}`.

## 4. Internal endpoints (`/i`, auth: service token, never proxied publicly)

Used by the voice agent's tools and workers (see voice doc §3.2): `POST /i/cart/items`, `PATCH /i/cart/items/{lineId}`, `DELETE /i/cart/items/{lineId}`, `GET /i/cart`, `POST /i/cart/filters`, `GET /i/menu/search?q=&filters=`, `GET /i/menu/items/{id}`, `GET /i/menu/suggestions`, `POST /i/human-help`, `POST /i/cart/checkout`. Cart is the pre-order draft keyed by guest session; checkout converts it to an `orders` row (channel `voice`).

Since ADR-013 those cart endpoints delegate to the same durable `CartService` as
`/g/cart*`: Postgres is authoritative, the voice tool and the guest tap write one
`cart_items` row set, and both emit `cart.updated`. `/i/cart/checkout` takes only
`{ "guest_session_id": "uuid", "cart_version": 3 }`: items and allergy flags are
read from the durable draft, a stale version returns `409 stale-cart` with the
current snapshot, and the draft is marked `converted` in the same transaction as
the `channel: "voice"` order.

Voice-gateway session bridge (ADR-005). The gateway has no database access, so every
`voice_sessions` / `voice_turns` write and every funnel event goes through these
endpoints with the service token. The guest token is verified inside the api; it is
never trusted as a branch claim by the gateway.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/i/voice/sessions` | Verify guest token, create/resume the voice session, return persona/greeting/providers and retention policy. |
| `GET` | `/i/voice/sessions/{id}/menu-context` | Compact, token-budgeted effective menu (id, name, price, dietary tags, allergens, top-3 modifiers, sold-out). |
| `POST` | `/i/voice/sessions/{id}/turns` | Append one `voice_turns` row (role, text, tool calls, per-stage latency, STT confidence). |
| `POST` | `/i/voice/sessions/{id}/events` | Report one funnel event: `voice.cart_first_item`, `voice.checkout_intended` or `voice.handoff`. |
| `POST` | `/i/voice/sessions/{id}/end` | Finalize outcome, turn count, average confidence and total latency → `voice.session_ended`. |

Bootstrap returns `session_id`, `org_id`, `branch_id`, `guest_session_id`, `table_id`,
`locale`, `persona`, `greeting`, `menu_version`, `providers`, `retention_days`. Sample
payloads and zod schemas live in `packages/shared-types/src/rest-internal.ts`; the WS
frame contract is in `packages/shared-types/src/voice.ts`.

## 5. Webhooks (signature-verified, idempotent via `webhook_events`)

| Path | Provider | Handling |
|---|---|---|
| `POST /webhooks/payments/stripe` | Stripe | Verify `Stripe-Signature`; on `payment_intent.succeeded` → `payment.captured` event; receipt job; order `closed` when fully settled. |
| `POST /webhooks/payments/razorpay` | Razorpay | Verify HMAC; same outcome. |
| `POST /webhooks/reservations/whatsapp` | Meta | Parse booking intent → pending reservation for manager confirmation. |

## 6. Error model (RFC 9457)

```json
{ "type": "https://rms.example/errors/sold-out",
  "title": "Item no longer available", "status": 409,
  "detail": "Beef Biryani was just 86'd",
  "suggestions": ["uuid-chicken-biryani", "uuid-mutton-biryani"],
  "sold_out_line_ids": ["uuid-cart-line"] }
```

`sold_out_line_ids` echoes the `line_id` of every unavailable line in the submission
(the cart line for `/g/cart/checkout`, the client line reference when the PWA sends one),
so the guest PWA can strike exactly those rows instead of the whole order. It is an
empty array when the client sent no line references.

`409 stale-cart` (cart checkout) carries `current_cart` and `current_version` so an
offline replay can re-render instead of silently dropping a tapped line.

Guest-facing errors never leak branch or tenant data beyond the active branch; 429 carries `Retry-After`; 5xx carries a support link (UI-41 behavior).
