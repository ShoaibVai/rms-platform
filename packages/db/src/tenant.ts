import { sql } from 'drizzle-orm';
import type { Database } from './client.js';

export interface TenantContext {
  orgId: string;
  /** One or more branches from the verified JWT/session. */
  branchIds: string[];
}

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Run `fn` in a transaction with RLS settings scoped to that transaction.
 *
 * `set_config(..., true)` is `SET LOCAL`: it cannot leak across requests or
 * pooled connections. Calling this outside a transaction would silently do
 * nothing, so the helper is the only supported tenant entry point.
 */
export async function withTenant<T>(
  db: Database,
  context: TenantContext,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  if (!context.orgId) throw new Error('tenant orgId is required');
  // An empty branch list is a valid *org-scoped* transaction: catalog tables
  // (guests, menu, settings) are protected by `rms.org_id`, while branch tables
  // see nothing. Never omit the setting itself — RLS must fail closed.

  return db.transaction(async (tx) => {
    await tx.execute(sql`
      select set_config('rms.org_id', ${context.orgId}, true),
             set_config('rms.branch_ids', ${context.branchIds.join(',')}, true)
    `);
    return fn(tx);
  });
}

/** Branch-only worker helper: derive the org via `rms_branch_scope`. */
export async function withBranchTenant<T>(
  db: Database,
  branchId: string,
  fn: (tx: Transaction, scope: BranchScope) => Promise<T>,
): Promise<T> {
  const scope = await resolveBranchScope(db, branchId);
  return withTenant(db, { orgId: scope.orgId, branchIds: [scope.branchId] }, (tx) => fn(tx, scope));
}

export interface BranchScope {
  orgId: string;
  branchId: string;
  locale: string;
  currency: string;
  timezone: string;
  voiceConfig: Record<string, unknown>;
  name: string;
}

interface BranchScopeRow {
  scope: unknown;
  [key: string]: unknown;
}

export async function resolveBranchScope(db: Database, branchId: string): Promise<BranchScope> {
  const result = await db.execute<BranchScopeRow>(sql`
    select rms_branch_scope(${branchId}::uuid) as scope
  `);
  const raw = result.rows[0]?.scope;
  if (!isBranchScope(raw)) {
    throw new Error(`branch ${branchId} is not active or does not exist`);
  }
  return {
    orgId: raw.org_id,
    branchId: raw.branch_id,
    locale: raw.locale,
    currency: raw.currency,
    timezone: raw.timezone,
    voiceConfig: raw.voice_config,
    name: raw.name,
  };
}

function isBranchScope(value: unknown): value is {
  org_id: string;
  branch_id: string;
  locale: string;
  currency: string;
  timezone: string;
  voice_config: Record<string, unknown>;
  name: string;
} {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.org_id === 'string' &&
    typeof candidate.branch_id === 'string' &&
    typeof candidate.locale === 'string' &&
    typeof candidate.currency === 'string' &&
    typeof candidate.timezone === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.voice_config === 'object' &&
    candidate.voice_config !== null
  );
}
