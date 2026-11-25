# Migrate and roll back

Applies to any release with `packages/db/drizzle/*.sql` changes (ADR-011).
Migrations are **expand-contract**: add/backfill/switch/drop across releases;
never destructive in one step.

## Pre-flight (staging)

```bash
git pull && pnpm install --frozen-lockfile
pnpm db:check            # journal consistency, no DB
pnpm db:drift            # no ungenerated schema changes
pnpm db:baseline:verify  # fresh DB: migrations + RLS/functions smoke
pnpm test:integration
```

Take a backup before touching production:

```bash
docker exec rms-postgres-1 pg_dump -U rms_owner -Fc rms > "rms-$(date +%F-%H%M).dump"
```

## Apply

```bash
# Stop writers so the expand step lands before new code starts using it.
docker compose stop worker api
pnpm db:migrate
docker compose --profile voice up -d api worker
curl -fsS http://localhost:3000/health
```

For an expand-contract release, old code must still work after the expand step.
Verify with `pnpm db:lint-rls` (37 tenant tables) and a smoke order
(QR → KDS) before starting the new image.

## Rollback

There are no down migrations. Choose one:

1. **Roll forward** — preferred. Ship a new expand migration that corrects the
   schema; keep the previous application image running if it is still compatible.
2. **Restore the snapshot** — when the schema change corrupted data:
   ```bash
   docker compose stop worker api
   docker exec -i rms-postgres-1 pg_restore -U rms_owner -d rms --clean --if-exists < rms-YYYY-MM-DD-HHMM.dump
   docker compose up -d api worker
   redis-cli -h 127.0.0.1 FLUSHALL   # outbox ids restart with the restored DB
   ```
   Redis must be flushed with the DB restore, otherwise the relay cursor and
   idempotency keys refer to rows that no longer exist.

Never re-run an edited migration; add a new one. After either path, run
`pnpm db:drift`, `pnpm db:schema:export` and `git diff --exit-code
docs/data/schema.sql` to prove the reference DDL matches.
