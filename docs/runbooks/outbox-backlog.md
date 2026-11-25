# Outbox backlog

The worker relays `outbox_events` → `rms:events` (ADR-003). Alert
`OutboxBacklog` fires when `rms_outbox_pending > 100` for 2 minutes. Symptoms:
KDS/guest sockets stop updating, loyalty/inventory/report consumers lag.

## Diagnose

```bash
# How many rows, how old is the head?
docker exec rms-postgres-1 psql -U rms_owner -d rms -c \
 "select count(*) as pending, min(occurred_at) as oldest
  from outbox_events where published_at is null;"

curl -fsS http://localhost:3101/metrics | grep rms_outbox_pending

# Is the relay alive and reading?
docker compose logs --tail=100 worker | grep -i outbox
docker exec rms-redis-1 redis-cli XINFO STREAM rms:events
docker exec rms-redis-1 redis-cli XINFO GROUPS rms:events
```

## Common causes and fixes

| Symptom | Cause | Fix |
|---|---|---|
| `pending` high, worker healthy, stream length static | Redis unreachable or auth failure | check `REDIS_URL`, `docker compose logs worker`; restore Redis |
| `pending` high, worker restarts | relay crash loop (`OUTBOX_POLL_MS`, DB role) | fix the error, restart worker, watch `rms_outbox_published_total` |
| relay logs `XADD` id errors | **stream id poisoned** by a manual `XADD *` (timestamp id ahead of outbox ids) | stop worker; rename the stream, recreate consumer groups, replay from `outbox_events` |
| one event blocks the stream | malformed event row | it goes to the DLQ; inspect `rms:events:dlq` (see `dlq-replay.md`) |

Stream recovery (only when ids are poisoned — never as a first response):

```bash
docker compose stop worker
docker exec rms-redis-1 redis-cli RENAME rms:events rms:events:poisoned-$(date +%s)
# recreate groups by restarting the worker and the API socket emitter
docker compose up -d worker api
```

The relay re-publishes unpublished rows, so consumers replay from the DB; the
renamed stream is a forensic copy and can be deleted after the backlog drains.

## Verify recovery

```bash
watch -n 2 "docker exec rms-postgres-1 psql -U rms_owner -d rms -t -c \
  'select count(*) from outbox_events where published_at is null;'"
curl -fsS http://localhost:3101/metrics | grep -E 'rms_outbox_pending|rms_outbox_published_total'
```

`pending` must fall to 0 and `OutboxBacklog` resolve. A socket event delivered
after recovery proves fan-out (`socket_delivery_total` increments).

## Related

- Published rows are pruned after 7 days (the offline replay window).
- The API only relays when `OUTBOX_RELAY_IN_API=true`; the worker owns it in
  compose. Do not enable both for long-lived deployments.
