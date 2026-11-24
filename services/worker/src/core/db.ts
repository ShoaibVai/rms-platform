import {
  closeDatabase as closeDrizzle,
  createDatabase as createDrizzle,
  resolveBranchScope as resolveDrizzleBranchScope,
  withBranchTenant as withDrizzleBranchTenant,
} from '@rms/db/drizzle';
import type { BranchScope, DatabaseClient, Transaction } from '@rms/db/drizzle';

export type WorkerDatabase = DatabaseClient;

/**
 * Worker DB access uses Drizzle. The runtime role is `rms_app` (no BYPASSRLS),
 * so every tenant read/write runs inside `withBranchTenant`. The event envelope
 * carries only `branch_id`; `rms_branch_scope` returns the owning org.
 */
export function createDatabase(): WorkerDatabase {
  return createDrizzle({ applicationName: 'rms-worker' });
}

export async function resolveBranchScope(
  db: WorkerDatabase,
  branchId: string,
): Promise<BranchScope> {
  return resolveDrizzleBranchScope(db, branchId);
}

export async function withBranchTenant<T>(
  db: WorkerDatabase,
  branchId: string,
  fn: (tx: Transaction, scope: BranchScope) => Promise<T>,
): Promise<T> {
  return withDrizzleBranchTenant(db, branchId, fn);
}

export async function closeDatabase(db: WorkerDatabase): Promise<void> {
  await closeDrizzle(db);
}

export type { BranchScope, Transaction };
