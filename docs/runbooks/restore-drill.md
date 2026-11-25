# Restore drill

Quarterly rehearsal on a **non-production** host. Goal: prove RPO/RTO and that
RLS, sequences and outbox cursors survive a restore.

## 1. Back up

```bash
docker exec rms-postgres-1 pg_dump -U rms_owner -Fc rms > drill.dump
docker exec rms-redis-1 redis-cli SAVE     # only for cursor comparison
```

## 2. Restore into a fresh database

```bash
docker exec rms-postgres-1 createdb -U rms_owner rms_restore
docker exec -i rms-postgres-1 pg_restore -U rms_owner -d rms_restore --no-owner < drill.dump
```

## 3. Verify

```bash
# Row counts match the source for the core ledgers.
docker exec rms-postgres-1 psql -U rms_owner -d rms_restore -c \
  "select 'orders', count(*) from orders union all
   select 'outbox', count(*) from outbox_events union all
   select 'audit', count(*) from audit_logs union all
   select 'print_jobs', count(*) from print_jobs;"

# RLS still guards the restored copy.
DATABASE_URL=postgresql://rms_app:<app-password>@localhost:5432/rms_restore \
  pnpm db:lint-rls
```

Start an API against the restored DB with `OUTBOX_RELAY_IN_API=false` and
`HONO_SOCKET_EMITTER=false`, then run the read-only checks:

```bash
E2E_API_PORT=3199 pnpm exec playwright test tests/e2e/surfaces.spec.ts
```

## 4. Cleanup

```bash
docker exec rms-postgres-1 dropdb -U rms_owner rms_restore
rm drill.dump
```

Record: backup size, restore duration, row-count deltas, and any gate that
failed. If a restore takes longer than the RTO in `docs/nfr`, open an incident.

## Pitfalls

- Restoring an older DB while Redis keeps newer outbox ids → flush Redis with
  the restore (`FLUSHALL`) or replay will skip events.
- `pg_restore --clean` needs the API/worker stopped; open connections block
  drops.
- Object storage (MinIO) is not covered by `pg_dump`; back up its volume
  separately.
