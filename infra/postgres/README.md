# Postgres bootstrap (dev / on-prem)

The base compose file no longer applies `docs/data/schema.sql` on first boot. Schema is
versioned through Drizzle migrations (`packages/db/drizzle/*.sql`) so every environment
follows the same path (ADR-011).

## Roles

`init/00-roles.sh` runs once on an empty data volume and creates:

| Role                          | Purpose               | Properties                              |
| ----------------------------- | --------------------- | --------------------------------------- |
| `rms_owner` (`POSTGRES_USER`) | migrations, DDL, seed | owner of the schema                     |
| `rms_app`                     | api + worker runtime  | `NOSUPERUSER NOBYPASSRLS`, not an owner |

The runtime URL (`DATABASE_URL`) must use `rms_app`; the migrate/seed URL
(`MIGRATE_DATABASE_URL`) must use `rms_owner`. If the app connects as the owner, RLS
is bypassed and the security model is a fiction.

## Commands

```bash
docker compose up -d postgres redis      # dev override publishes 5432/6379
pnpm db:migrate                          # uses MIGRATE_DATABASE_URL
pnpm db:seed                             # idempotent
pnpm db:lint-rls                         # every tenant table has RLS + a policy
pnpm db:parity                           # schema.sql vs migrations (two DBs)
```

## Reset

```bash
docker compose down -v                   # drops pgdata; roles re-created on boot
docker compose up -d postgres redis
pnpm db:migrate && pnpm db:seed
```

For a throwaway local verify without Docker:

```bash
createdb rms_sql && createdb rms_drizzle
DATABASE_URL=postgresql://…/rms_sql pnpm --filter @rms/db exec tsx scripts/apply-sql.ts ../../docs/data/schema.sql
MIGRATE_DATABASE_URL=postgresql://…/rms_drizzle pnpm db:migrate
PARITY_SQL_URL=… PARITY_DRIZZLE_URL=… pnpm db:parity
```
