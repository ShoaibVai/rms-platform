# Socket.IO scaling

One Socket.IO server lives inside the API (`hono/realtime.ts`, ADR-002) with the
Redis adapter. Clients connect to `/guest`, `/staff`, `/kds` or `/admin`; rooms
are per branch/order/station and are authorized in the handshake middleware.

## Topology rules

- **Every API replica** that serves sockets runs with `HONO_SOCKET_EMITTER=true`.
- All replicas in one environment share **one** `SOCKET_CONSUMER_GROUP`
  (e.g. `api-prod`). Redis Streams then delivers each event to exactly one
  replica; the adapter fans the emit out to every socket in the room across
  replicas. Do not give replicas different groups unless you intend duplicate
  emits.
- Never run a second, older API image (pre-cutover Nest) as an emitter. The
  Hono process is the only API entrypoint.
- The worker never emits sockets.

## Why sticky sessions are not required

Clients prefer the `websocket` transport (nginx upgrades `/socket.io/`), which
is inherently sticky. If you force long-polling, enable sticky sessions at the
load balancer; otherwise polling requests can land on a replica that does not
own the engine.io session.

## Capacity and checks

```bash
curl -fsS http://localhost:3000/metrics | grep -E 'socket_delivery_seconds_count|socket_delivery_total'
docker exec rms-redis-1 redis-cli XINFO GROUPS rms:events
docker exec rms-redis-1 redis-cli PUBSUB CHANNELS 'socket.io*'
```

Budgets (AGENTS §5D, `infra/prometheus-rules.yml`):

- `socket_delivery_seconds` p99 < 0.3 s target, alert at 0.45 s.
- `SocketDeliverySilent` fires when events are published but no delivery is
  recorded for 15 minutes — check the emitter group and the Redis adapter.

## Reconnect and replay

Reconnect sends `X-Last-Event-Id`; the server replays missed events for the
client's rooms, then resumes live. Beyond the 7-day outbox window the client
takes a snapshot (`state.resync`). A client that reconnects more than a few
seconds behind should be checked for an event loop or a blocked tab.

## Scaling out

1. Add replicas with the same image, Redis URL and consumer group.
2. Confirm `socket_delivery_total` increases while p99 stays under budget.
3. Watch Redis `CLIENT LIST` / `INFO stats` for connection pressure; the adapter
   uses two connections per replica (pub + sub) plus the shared client.
4. Scale the worker independently; relay throughput is its own concern.
