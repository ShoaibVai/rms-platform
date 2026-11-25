# 02 — Real-Time Channels (Socket.IO over Redis adapter)

One Socket.IO server inside `api`; Redis adapter lets any replica emit to any connected client. Client connects to the namespace matching its surface; server joins it to rooms. Reconnect carries `X-Last-Event-Id` (the last `outbox_events.id` it processed) → server replays missed events for its rooms, then resumes live (offline-safe, ADR-006).

## 1. Namespaces & rooms

| Namespace | Who connects | Rooms joined | Spec |
|---|---|---|---|
| `/guest` | Guest PWA (guest token) | `menu:{branchId}` — live menu deltas; `order:{orderId}` — order tracking; `table:{tableId}` — help-request acks and `cart.updated` | CUS-02, 06, 09 |
| `/staff` | Staff PWA (JWT) | `branch:{branchId}` — floor + orders; `help:{branchId}` — human-help alerts; `approvals:{branchId}` | OPS-05, 07 |
| `/kds` | KDS App (JWT, device profile) | `kds:{branchId}` — all routed tickets; `station:{branchId}:{station}` — station view | OPS-02, 03 |
| `/admin` | Admin Web (JWT ≥ manager) | `branch:{branchId}` — KPI/floor/KDS widget feed | MGT-01 |

Authorization happens in the Socket.IO middleware (JWT or guest token); room joins are validated server-side (a waiter token cannot join a branch it isn't assigned to).

## 2. Message envelope

Every push uses the same envelope — the event catalog payload plus delivery metadata:

```json
{
  "id": 481523,                    // outbox_events.id — cursor for offline replay
  "type": "order.line_bumped",     // event catalog key
  "branch_id": "uuid-branch",
  "occurred_at": "2026-11-22T12:33:41Z",
  "payload": { }
}
```

## 3. Key channel payloads

### `order.placed` → rooms `kds:{branchId}`, `branch:{branchId}` (OPS-02, UI-24)
```json
{ "order_id": "uuid-ord", "order_no": "T12-0034", "table_label": "T12",
  "channel": "qr", "fired_at": null, "items": [
    { "line_id": "uuid-ln", "name": "Beef Biryani", "qty": 2,
      "station": "grill", "notes": "one without onion",
      "allergy_callout": "PEANUT ALLERGY — GUEST 1", "status": "pending" } ],
  "allergy_flags": ["peanuts"] }
```
KDS renders one ticket card per station present; aging color derives client-side from `fired_at` (set by `order.fired`).

### `item.sold_out` → rooms `menu:{branchId}`, plus voice-gateway session push (CUS-02, UI-17/18)
```json
{ "menu_item_id": "uuid-item", "name": "Beef Biryani",
  "suggestions": ["uuid-chicken-biryani", "uuid-mutton-biryani"] }
```
Guest PWA overlays the sold-out badge; voice-gateway injects the change into active sessions so the agent can interrupt with alternatives.

### `order.status_changed` → room `order:{orderId}` (CUS-06, SCR-05)
```json
{ "order_id": "uuid-ord", "status": "ready",
  "item_status": [ { "line_id": "uuid-ln", "status": "ready" } ] }
```

### `table.status_changed` → rooms `branch:{branchId}` (MGT-04, UI-28)
```json
{ "table_id": "uuid-tbl", "label": "T12", "status": "occupied",
  "open_order_id": "uuid-ord", "seats": 4 }
```

### `human_help.requested` → room `help:{branchId}` (CUS-09, UI-14)
```json
{ "request_id": "uuid", "table_label": "T12", "reason": "question about allergens",
  "requested_at": "2026-11-22T12:41:02Z" }
```
Staff PWA shows a toast + optional audible alert; ack via REST closes the loop.

### `inventory.low_stock` → room `branch:{branchId}` (manager scope) (MGT-02, UI-33)
```json
{ "ingredient_id": "uuid-ing", "name": "Basmati Rice", "qty_on_hand": "4.500",
  "reorder_level": "10.000", "unit": "kg" }
```

### `payment.captured` → rooms `order:{orderId}`, `branch:{branchId}` (CUS-04)
```json
{ "order_id": "uuid-ord", "payment_id": "uuid-pay", "amount": "1120.00",
  "tip_amount": "100.00", "method": "upi_qr", "provider": "razorpay" }
```

### `kpi.tick` → room `branch:{branchId}` (admin dashboard, 15 s aggregate) (MGT-01, UI-27)
```json
{ "covers_today": 142, "avg_ticket": "980.00", "open_tables": 6,
  "kds_load": { "grill": 4, "fry": 2, "cold": 1 }, "sales_today": "139160.00" }
```

### `cart.updated` → rooms `table:{tableId}`, `branch:{branchId}` (ADR-013, UI-10/13)
```json
{ "cart_id": "uuid-cart", "guest_session_id": "uuid-guest-session",
  "table_id": "uuid-tbl", "version": 3, "status": "open",
  "items": [ { "line_id": "uuid-line", "menu_item_id": "uuid-item",
               "name": "Beef Biryani", "qty": 2, "unit_price": "480.00",
               "modifiers": [], "notes": "one without onion" } ],
  "totals": { "subtotal": "1000.00", "tax": "50.00", "service_charge": "100.00",
              "discount": "0.00", "total": "1150.00" },
  "filters": { "allergens": ["peanuts"] }, "allergy_flags": ["peanuts"],
  "updated_at": "2026-11-22T12:33:41Z" }
```
The full snapshot is pushed on every tap or voice tool (never a delta): clients apply it
only when `version` is greater than the last they saw, which is what keeps a phone and
the voice agent in step. `voice-gateway-cart` turns the same event into a `cart.delta`
WS frame for the active session.

### `print.requested` → **no client room** (ADR-014)
The payload (`print_job_id, order_id, kind, station, requested_by, requested_at`) is a
command for `worker-kot-print`, not a UI delta. The KDS reads printer state from
`GET /a/branches/{id}/print-jobs`; the event never enters `targetsForEvent`.

## 4. Delivery guarantees

- **Transport event name**: envelopes and `state.resync` are delivered on the Socket.IO
  event `event` (`REALTIME_EVENT` in `@rms/shared-types`).

- **Ordering**: per room, events are ordered by `outbox_events.id` (single writer sequence); clients ignore ids ≤ last seen.
- **At-least-once**: consumers (UI, KDS state mirrors) are idempotent by event `id`.
- **Backpressure**: KDS batch repaints on `requestAnimationFrame`; if a client falls > 500 events behind it receives a `state.resync` message and re-fetches the snapshot via REST.
- **Latency budget**: commit→socket delivery p99 < 300 ms on LAN (NFR doc); measured per channel in Prometheus (`socket_delivery_seconds` histogram, labeled by event type).
