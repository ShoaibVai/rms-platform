# worker — outbox relay + async side effects (ADR-003)

Phase 3 implementation. The worker owns the **outbox relay** and every side-effect
consumer. The stream → Socket.IO bridge stays in `api` (ADR-002: one Socket.IO server),
so this process never holds a socket server.

| Consumer           | Group              | Trigger                                       | Effect                                                                                                  |
| ------------------ | ------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `outbox-relay`     | —                  | poll 200 ms + `LISTEN rms_outbox`             | XADD to `rms:events` with `outbox_events.id`; mark `published_at`                                       |
| `kot-print`        | `worker-kot-print` | `order.placed`, `order.item_added`            | ESC/POS KOT to `PRINTER_ENDPOINTS`; writes `print_jobs` status/attempts (OPS-09/UI-25)                  |
| `inventory-deduct` | `worker-inventory` | `order.fired`                                 | recipe × qty → `inventory_movements` + `branch_inventory`; `inventory.deducted` / `inventory.low_stock` |
| `notify`           | `worker-notify`    | `order.closed`, `reservation.created/updated` | receipt / confirmation to the durable Redis notification outbox                                         |
| `loyalty`          | `worker-loyalty`   | `order.closed`                                | idempotent `loyalty_transactions` accrual + tier update                                                 |
| `report-rollup`    | `worker-reports`   | `order.closed`, `payment.captured`            | daily Redis hash (`orders`, sales/tips minor units) for MGT-09/17                                       |
| `retention`        | —                  | hourly timer                                  | prune published outbox (7 d), expired voice turns (branch policy), DLQ                                  |

All stream consumers are idempotent by event id (Redis dedupe, TTL 48 h). Exhausted or
malformed deliveries go to `rms:events:dlq` with `reason`, `consumer`, `stream_id`,
`failed_at`, `error` and the raw fields, then are acknowledged so one poison event cannot
stall a group. The relay holds a Postgres advisory lock (`rms:outbox:relay`) so extra
replicas become standbys rather than duplicate publishers.

Database access is **Drizzle** (`@rms/db/drizzle`), not Prisma. Every tenant write runs
inside `withBranchTenant`, and the relay keeps a direct `pg` connection for
`LISTEN`/advisory locks (transaction-pooling proxies would break `LISTEN`).

BullMQ is not used. Phase 3 event fan-out uses Redis Streams consumer groups, which is the
ADR-003 contract; adding a second queue for the same work would be an unnecessary transport.

## Run

```bash
pnpm --filter @rms/worker build
node services/worker/dist/main.js

# probes
curl -fsS http://localhost:3101/health
curl -fsS http://localhost:3101/metrics
```

Environment (see `.env.example`): `DATABASE_URL`, `REDIS_URL`,
`WORKER_METRICS_PORT`, `WORKER_STREAM_START_ID` (`$` live-only / `0` replay),
`PRINTER_ENDPOINTS`, `NOTIFY_SINK` (`redis | http | noop`), `RETENTION_ENABLED`.
The runtime DB role is `rms_app` (no `BYPASSRLS`); `rms_branch_scope()` resolves the
owning org for an event that carries only `branch_id`.
