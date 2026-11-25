# DLQ replay

`rms:events:dlq` holds every delivery the worker exhausted or rejected
(ADR-003). The alert `EventDlqNotEmpty` fires while it is non-empty.

## 1. Inspect

```bash
docker exec rms-redis-1 redis-cli XLEN rms:events:dlq
docker exec rms-redis-1 redis-cli XRANGE rms:events:dlq - + COUNT 5
```

Entry fields:

| field | meaning |
|---|---|
| `consumer` | `worker-kot-print`, `worker-inventory`, `worker-loyalty`, `worker-notify`, `worker-reports` |
| `reason` | `failed` (max attempts) or `malformed` |
| `stream_id` | original `rms:events` id |
| `failed_at` | ISO timestamp |
| `error` | last error (2 KB) |
| `raw` | JSON object with the original `id`, `type`, `branch_id`, `occurred_at`, `payload` |

Also check `rms_worker_dlq_written_total{consumer,reason}` and the worker logs
(`event moved to DLQ`).

## 2. Fix the cause first

- `malformed`: the producer wrote a payload the consumer cannot parse. Fix the
  producer or the schema; do not replay until it can succeed.
- `failed` with printer errors: check `PRINTER_ENDPOINTS`, the printer host and
  `rms_worker_print_jobs_total{outcome="failed"}`.
- `failed` with database errors: check `rms_app`/RLS and the migration state.

## 3. Replay one entry

```bash
docker exec rms-redis-1 redis-cli XRANGE rms:events:dlq - + COUNT 1
# Copy `raw` (valid JSON). Re-add it with a fresh stream id; keep the envelope id.
docker exec -i rms-redis-1 redis-cli XADD rms:events '*' \
  id 48123 type order.item_added branch_id <branch-uuid> \
  occurred_at 2026-11-24T12:00:00.000Z payload '<payload-json>'
```

Consumers dedupe by envelope `id` for 48 h, so a replay inside that window is
side-effect free for already-applied events. Outside the window, verify the
ledger (`inventory_movements`, `print_jobs`, `loyalty_transactions`) before
replaying anything that mutates.

After the consumer processes it, remove the DLQ row:

```bash
docker exec rms-redis-1 redis-cli XDEL rms:events:dlq <dlq-entry-id>
```

## 4. Bulk replay

For a blocked consumer, replay in order and watch the gauge drain:

```bash
watch -n 2 "docker exec rms-redis-1 redis-cli XLEN rms:events:dlq"
# and, per consumer, rms_worker_dlq_written_total must stop increasing
```

If the same event dead-letters again, stop and fix the root cause; repeated
replays will not converge. Post-incident: add a regression test for the payload
shape in `tests/contract` or the consumer spec.
