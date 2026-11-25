# db — Drizzle schema, migrations & seed

`packages/db/src/schema/*` is the authoritative schema (ADR-011). RLS policies,
`SECURITY DEFINER` functions, triggers and grants stay SQL-first in
`packages/db/drizzle/*.sql`; `docs/data/schema.sql` is a generated reference.

```
packages/db/
├── src/
│   ├── schema/                   # Drizzle schema (one module per bounded context)
│   ├── client.ts                 # createDatabase / getDatabase (pg Pool)
│   ├── drizzle.ts                # public entrypoint (`@rms/db/drizzle`)
│   └── tenant.ts                 # withTenant (SET LOCAL rms.org_id / rms.branch_ids)
├── drizzle/                      # generated migrations + RLS/functions (SQL)
└── scripts/
    ├── apply-sql.ts              # apply schema.sql (parity fixture)
    ├── lint-rls.ts               # every tenant table must have RLS + a policy
    ├── parity.ts                 # information_schema diff vs schema.sql
    └── seed.ts                   # idempotent demo fixture
```

## Commands

```bash
pnpm db:generate     # drizzle-kit generate
pnpm db:migrate      # apply Drizzle migrations (owner role)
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
