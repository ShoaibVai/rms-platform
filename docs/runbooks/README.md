# Runbooks

Operational procedures for the RMS pilot. Each runbook is written for an on-call
engineer with shell access to the compose host or cluster; commands assume the
repository root and `docker compose` (service names `postgres`, `redis`, `api`,
`worker`, `voice-gateway`, `nginx`).

| Runbook | When to use |
|---|---|
| [migrate-and-rollback](./migrate-and-rollback.md) | Applying a release, or a migration failed |
| [restore-drill](./restore-drill.md) | Quarterly restore rehearsal, or data loss |
| [dlq-replay](./dlq-replay.md) | `rms:events:dlq` is non-empty |
| [outbox-backlog](./outbox-backlog.md) | `rms_outbox_pending` is growing |
| [socketio-scaling](./socketio-scaling.md) | Adding API replicas / realtime lag |
| [voice-provider-failover](./voice-provider-failover.md) | STT/LLM/TTS outage or latency budget breach |
| [tenant-onboarding](./tenant-onboarding.md) | New restaurant/branch go-live |

Baseline facts:

- Migrations are expand-contract Drizzle SQL in `packages/db/drizzle/`; applied as
  the owner role via `pnpm db:migrate`. Never edit an applied migration.
- CI gates: `db:drift`, `db:baseline:verify`, a `db:schema:export` diff, the
  full role × endpoint security matrix, and a Docker image build.
- `/health` on the API, worker (`:3101`) and voice gateway (`:3102`);
  `/metrics` on all three (Prometheus rules in `infra/prometheus-rules.yml`).
- The API is Hono (`dist/hono/main.js`); the worker owns the outbox relay.
