# ADR-004 — Multi-tenancy: shared schema, branch_id column + Postgres RLS

**Status**: Accepted · **Date**: 2026-11-22

## Context
MGT-10 requires one organization owning many branches, with per-branch isolation of menu pricing/availability, staff, floor, and reports — plus cross-branch views for owners. TEC-02 also allows a branch to be deployed self-hosted and standalone.

## Decision
**Single database, shared schema, discriminator columns + Row-Level Security**:

- Catalog tables (menu, ingredients, suppliers, guests) keyed by `org_id`; operational tables (orders, tables, shifts, inventory) keyed by `branch_id`.
- RLS policies compare `branch_id` to `current_setting('rms.branch_ids')`, set per request/transaction from the JWT (a token can carry several branches for multi-site managers).
- Menu overrides (`branch_menu_overrides`) express per-branch price/availability on top of the org catalog — effective menu is a join, not a copy.
- Guest-facing reads go through a `SECURITY DEFINER` function exposing only the active branch's in-stock menu.

## Consequences
**Positive**: cross-branch owner queries are one SELECT; one migration path; self-host mode runs the same schema with a single org/branch; RLS is defense-in-depth behind the application guard (a bug in token claims does not leak another branch's data).
**Negative**: every tenant table carries `branch_id` and needs a policy (enforced by a CI lint that fails if a new table with `branch_id` lacks RLS); indexes get slightly wider; a noisy branch can affect shared DB (mitigated by per-branch rate limits and the capacity doc's growth triggers).
**Rejected**: schema-per-branch (migration explosion at 100+ branches); database-per-branch on-prem only (fine for single branch, untenable for cloud multi-branch consolidation).
