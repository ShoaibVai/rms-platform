# 03 — Domain Event Catalog (TEC-08)

## 1. Mechanics

```mermaid
flowchart LR
    TX["api transaction\n(domain write + outbox row)"] --> PG[("outbox_events\n(published_at NULL)")]
    PG -->|"relay poll 200 ms"| RELAY["worker: outbox relay"]
    RELAY --> RS[("Redis Stream\nrms:events")]
    RS --> C1["socket emitter → rooms"]
    RS --> C2["KOT/receipt printer"]
    RS --> C3["inventory deduct"]
    RS --> C4["notify (SMS/WA/email)"]
    RS --> C5["loyalty accrual"]
    RS --> C6["report rollups (batch)"]
```

- **Atomicity**: the outbox row is written in the same DB transaction as the domain change — no dual-write anomalies (ADR-003).
- **Delivery**: at-least-once; consumers dedupe by `(event_type, aggregate_id, seq)`.
- **Naming**: `{aggregate}.{action}` past tense, snake_case.
- **Envelope**: see realtime doc §2 (`id`, `type`, `branch_id`, `occurred_at`, `payload`).
- Versioning: breaking payload change ⇒ new event type suffix `_v2`; consumers support both for one release.

## 2. Catalog

### Ordering

| Event | Producer | Payload (essentials) | Consumers → effect |
|---|---|---|---|
| `order.placed` | ordering | `order_id, order_no, table_id, channel, items[], allergy_flags, totals` | Socket: `kds:*`+`branch:*`; KOT print; guest `order:*` |
| `order.fired` | ordering | `order_id, fired_at, lines[{line_id, station}]` | KDS station routing (tickets appear); inventory deduction; `estimated_prep` to guest |
| `order.item_added` | ordering | `order_id, line{…}` (fired lines only) | KDS update (existing ticket); KOT re-print |
| `order.item_voided` | ordering | `order_id, line_id, reason, approved_by` | KDS strike-through; P&L waste tracking |
| `order.line_bumped` | kds | `line_id, station` | KDS state; expo view progress |
| `order.ready` | kds | `order_id` | Guest status screen (SCR-05); staff toast; table hint |
| `order.closed` | ordering | `order_id, totals, payment_ids[]` | Loyalty accrual; CRM visit rollup; report rollup; receipt email |

### Cart & printing (ADR-013, ADR-014)

| Event | Producer | Payload (essentials) | Consumers → effect |
|---|---|---|---|
| `cart.updated` | cart (api) | `cart_id, guest_session_id, table_id, version, status, items[], totals, filters, allergy_flags, updated_at` | Socket: guest `table:{tableId}` + `branch:*`; `voice-gateway-cart` group pushes `cart.delta` to the active session. Clients ignore a stale `version`. |
| `print.requested` | kds (api) | `print_job_id, order_id, kind, station, requested_by, requested_at` | `worker-kot-print` only — **no client room**; the worker drives the job `queued → printed/partial/failed`. |

`cart.updated` is the tap↔voice convergence point: one Postgres cart, one event, every
surface. It always carries the **full snapshot**, so a client never has to merge deltas,
and `version` is the optimistic-concurrency token checkout echoes back.

```json
{ "cart_id": "uuid-cart", "guest_session_id": "uuid-guest-session",
  "table_id": "uuid-tbl", "version": 3, "status": "open",
  "items": [ { "line_id": "uuid-line", "menu_item_id": "uuid-item",
               "name": "Beef Biryani", "qty": 2, "unit_price": "480.00",
               "modifiers": [ { "id": "uuid-mod", "name": "Extra raita", "price_delta": "40.00" } ],
               "notes": "one without onion" } ],
  "totals": { "subtotal": "1000.00", "tax": "50.00", "service_charge": "100.00",
              "discount": "0.00", "total": "1150.00" },
  "filters": { "allergens": ["peanuts"] }, "allergy_flags": ["peanuts"],
  "updated_at": "2026-11-22T12:33:41Z" }
```

```json
{ "print_job_id": "uuid-job", "order_id": "uuid-ord", "kind": "kot_reprint",
  "station": "grill", "requested_by": "uuid-staff",
  "requested_at": "2026-11-22T12:33:41Z" }
```

### Menu & availability

| Event | Producer | Payload | Consumers |
|---|---|---|---|
| `item.sold_out` | menu / kds / inventory countdown | `menu_item_id, name, suggestions[]` | Guest menu room (badge UI-17); voice sessions (interrupt UI-18); admin |
| `item.restored` | menu | `menu_item_id` | Same rooms, reverse |
| `menu.published` | menu | `branch_id, menu_version` | Guest PWA cache revalidation |

### Floor & reservations

| Event | Producer | Payload | Consumers |
|---|---|---|---|
| `table.status_changed` | floor | `table_id, label, status, open_order_id` | Staff floor widget; admin live floor (UI-28) |
| `reservation.created` / `reservation.updated` | reservations | `reservation_id, slot, party_size, status, guest_id` | Admin floor plan; confirmations (SMS/WA) |
| `human_help.requested` | guest / voice | `request_id, table_id, reason` | `help:{branch}` room + staff toast + audible alert (UI-14, OPS-07) |
| `human_help.resolved` | staff | `request_id, staff_id` | Closes loop on guest screen |

### Payments

| Event | Producer | Payload | Consumers |
|---|---|---|---|
| `payment.captured` | payments (webhook) | `payment_id, order_id, amount, tip_amount, method, provider` | Guest order room (payment UI closes); shift expected-cash calc; tip pool |
| `payment.failed` | payments | `payment_id, order_id, reason_code` | Guest retry prompt (UI-41) |
| `refund.issued` | payments | `payment_id, order_id, amount` | Reports; CRM note |

### Inventory & procurement

| Event | Producer | Payload | Consumers |
|---|---|---|---|
| `inventory.deducted` | inventory worker | `ingredient_id, qty, order_id` | Ledger row (movement `sale`); reorder check |
| `inventory.low_stock` | inventory worker | `ingredient_id, name, qty_on_hand, reorder_level` | Admin room (UI-33); optional PO draft |
| `inventory.adjusted` | inventory | `ingredient_id, delta, reason, staff_id` | Audit; variance reports |
| `po.received` | procurement | `po_id, items[{ingredient_id, qty}]` | `purchase` movements; supplier cost update |

### Staffing

| Event | Producer | Payload | Consumers |
|---|---|---|---|
| `shift.opened` / `shift.closed` | staffing | `shift_id, staff_id, variance?` | Manager alerts; payroll export |
| `clock.in` / `clock.out` | staffing | `staff_id, at` | Time-clock report; labor forecast |

### Voice (MGT-18)

| Event | Producer | Payload | Consumers |
|---|---|---|---|
| `voice.session_started` | voice-gateway | `session_id, branch_id, locale` | Funnel counter |
| `voice.cart_first_item` | voice-gateway | `session_id, menu_item_id` | Funnel counter (drop-off analysis) |
| `voice.checkout_intended` | voice-gateway | `session_id, cart_total` | Funnel |
| `voice.handoff` | voice-gateway | `session_id, reason` | Funnel + help room |
| `voice.session_ended` | voice-gateway | `session_id, outcome, turn_count, stt_confidence_avg, total_latency_ms` | Session row finalization; UI-36 funnel chart |

## 3. Consumer idempotency & ordering rules

1. **Dedupe table**: each consumer keeps `(event_id)` in Redis (TTL 48 h); repeated delivery is a no-op.
2. **Ordering-sensitive consumers** (KDS emitter, receipt email) consume the Redis Stream consumer group per branch — single group ordering by stream id.
3. **Order-insensitive consumers** (analytics rollups, loyalty) process with retries; failure goes to a dead-letter stream `rms:events:dlq` with Grafana alerting.
4. **Retention**: `outbox_events` rows are pruned after 7 days published (guest offline replay window is 7 days — beyond that, clients take a full snapshot).

## 4. Phase 3 consumer groups (implemented)

| Consumer | Group | Notes |
|---|---|---|
| socket emitter | `api-sockets` | stays in `api`; ADR-002 one Socket.IO server |
| KOT print | `worker-kot-print` | `order.placed`, `order.item_added`; `print.requested` is routed here (ADR-014) but the reprint branch is still pending |
| inventory | `worker-inventory` | `order.fired`; recipe × qty, deduped by `reference.event_id` |
| notify | `worker-notify` | `order.closed`, reservation events; consent checked first |
| loyalty | `worker-loyalty` | `order.closed`; `(account, order, reason)` makes replay a no-op |
| reports | `worker-reports` | daily Redis rollups (batch path) |
| voice menu | `voice-gateway-menu` | only `item.sold_out` / `item.restored`; no DB |
| voice cart | `voice-gateway-cart` | only `cart.updated`; pushes `cart.delta` to the active session (ADR-013). Group defined; the consumer is not built yet. |

Voice funnel events are produced by `voice-gateway` but written by `api` through
`/i/voice/sessions/{id}/events` (the gateway has no DB access). Every consumer dedupes by
event id in Redis (48 h) and moves exhausted deliveries to `rms:events:dlq`.
