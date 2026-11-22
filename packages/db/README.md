# db — Prisma schema, migrations & seed

Authoritative DDL is [`docs/data/schema.sql`](../../docs/data/schema.sql). This package
mirrors it 1:1 and adds the operational tooling.

```
packages/db/
├── schema.prisma                 # Prisma mirror (models, relations, indexes)
├── migrations/
│   ├── 0001_init/migration.sql   # schema.sql + RLS + functions + grants
│   └── migration_lock.toml
└── scripts/
    ├── apply-sql.ts              # apply schema.sql (parity fixture)
    ├── lint-rls.ts               # every tenant table must have RLS + a policy
    ├── parity.ts                 # information_schema diff vs schema.sql
    └── seed.ts                   # idempotent demo fixture
```

## Commands

```bash
pnpm db:generate     # prisma generate
pnpm db:migrate      # prisma migrate deploy (owner role)
pnpm db:seed         # idempotent fixture; safe to run twice
pnpm db:reset        # drop + migrate + seed (dev only)
pnpm db:lint-rls     # CI gate for ADR-004
pnpm db:parity       # CI gate: schema.sql vs migrations
```

`db:migrate` and `db:seed` need the **owner** URL (`MIGRATE_DATABASE_URL`), not the
runtime role. The app/worker connect as `rms_app` (`DATABASE_URL`) so RLS is enforced.

## Seed data

- Org `rms-demo`; `branch-1` (en, persona Ayesha) and `branch-2` (bn, persona Sabu).
- 6 roles × default permission matrix, 6 staff (`*@demo.rms`, dev password `demo1234!`).
- 12 menu items, 3 modifier groups, 8 modifiers, per-branch overrides (price + 86).
- 20 tables with unique QR tokens, 2 zones per branch.
- 10 ingredients, 3 recipes, stock, movements, one received PO.
- 5 orders across `qr`/`waiter`/`voice`, 5 payments (split + cash + pending).
- Shifts, tips, time clock, schedule, reservations, loyalty, voice sessions/turns.
- Audit row, webhook row, 3 outbox events (2 unpublished for Phase 3).
