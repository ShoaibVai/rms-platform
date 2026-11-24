# ADR-011 — Drizzle ORM is the schema source of truth; RLS stays SQL

**Status**: Accepted · **Date**: 2026-11-24
**Amends**: AGENTS §2/§6, ADR-004 (implementation detail only)

## Context

`docs/data/schema.sql` is currently the DDL source of truth and
`packages/db/schema.prisma` mirrors it 1:1 via `db:parity`. Moving to Drizzle
makes the TypeScript schema the authoring surface. Keeping SQL as the highest
authority would require hand-maintaining a second full schema and a parity tool
that cannot express RLS, SECURITY DEFINER functions, triggers or grants.

## Decision

1. **Drizzle TypeScript schema is authoritative** (`packages/db/src/schema/*`).
2. **RLS, SECURITY DEFINER functions, triggers and grants remain SQL-first**
   in `packages/db/drizzle/*.sql`. Drizzle Kit does not manage roles
   (`entities.roles: false`); `infra/postgres/init` owns `rms_app`.
3. `docs/data/schema.sql` becomes a **generated, reviewed artifact** produced by
   `pnpm db:schema:export` (`pg_dump --schema-only`), checked in CI.
4. `pnpm db:parity` is replaced by:
   - `pnpm db:check` (Drizzle migration journal),
   - `pnpm db:drift` (no ungenerated schema changes),
   - `pnpm db:baseline:verify` (fresh DB migration smoke + RLS/function checks).
5. The existing Prisma migration chain is frozen. Existing databases are
   baselined with `drizzle-kit pull --init`; custom migrations are idempotent.
6. Expand-contract remains mandatory. Never edit an applied migration.

## Consequences

**Positive**: one authoring surface, typed queries, no Prisma engine, and
`set_config(..., true)` transactions that preserve ADR-004 exactly.

**Negative**: reviewers must read generated SQL; `citext`, `char(3)`, partial
indexes, BRIN and fillfactor need custom types/SQL; the baseline must be verified
against a clone. `schema.sql` comments are replaced by generated DDL.

**Rejected**: Prisma-first with Drizzle as a query layer (two ORMs); SQL-first
with Drizzle as a mirror (two full schemas to maintain); Drizzle Kit-managed RLS
(removing the last policy can disable RLS).
