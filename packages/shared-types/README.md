# shared-types — the contract source of truth

TypeScript types + zod schemas for REST DTOs, event payloads (the 31-event catalog),
realtime messages and the default RBAC matrix. Imported by api, worker, voice-gateway
and all apps — one definition, no drift.

```
src/
├── primitives.ts     # money/quantity/uuid/ISO types, i18n, pagination
├── events.ts         # EVENT_TYPES, EventEnvelope<T>, per-event payload + zod schema
├── realtime.ts       # namespaces, rooms, channel payloads, state.resync, kpi.tick
├── rest.ts           # RFC 9457 problem+json, session/menu/order/payment DTOs
├── rest-staff.ts     # /s orders, approvals, KDS, floor, shifts
├── rest-admin.ts     # /a branches, menu, inventory, reports, settings, RBAC
├── rest-internal.ts  # /i cart, menu search, checkout
├── rest-webhooks.ts  # Stripe / Razorpay / WhatsApp intake
├── permissions.ts    # permission keys + default role matrix
└── index.ts          # the only barrel
```

Key rules:

- **Money is a decimal string** (`"1120.00"`), never a number.
- Event names are `{aggregate}.{action}`, past tense, snake_case. Breaking payloads get
  a `_v2` suffix and both versions are supported for one release.
- `EventEnvelope<T>` is `{ id, type, branch_id, occurred_at, payload }`; `id` is
  `outbox_events.id` and the offline replay cursor.
- REST wire fields stay `snake_case` to match the DB/API. Service internals may use
  camelCase and map once at the boundary.

## Verify

```bash
pnpm --filter @rms/shared-types build
pnpm test:contract
```

Contract tests parse one documented sample payload per event and assert the RFC 9457
problem shape. Adding an event requires: a catalog row in
`docs/contracts/03-event-catalog.md`, a type in `EVENT_TYPES`, a zod schema, and a
fixture in `tests/contract/fixtures/event-samples.ts`.
