/**
 * @rms/db — Prisma client and the tenant-scoped transaction helper.
 *
 * Runtime code must connect as `rms_app` (non-owner, no BYPASSRLS) and wrap every
 * request in `withTenant(...)` so RLS policies see `rms.org_id` / `rms.branch_ids`.
 */
import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';

export * from '@prisma/client';

export interface TenantContext {
  orgId: string;
  /** One or more branches from the verified JWT. Multi-site managers carry several. */
  branchIds: string[];
}

const globalForPrisma = globalThis as unknown as { rmsPrisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.rmsPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.rmsPrisma = prisma;
}

export function createPrismaClient(): PrismaClient {
  return new PrismaClient();
}

/**
 * Run `fn` in a transaction on a caller-supplied client with the tenant context
 * set for the duration. `set_config(..., true)` is transaction-local, so it
 * cannot leak across requests (ADR-004).
 */
export async function withTenantClient<T>(
  client: PrismaClient,
  context: TenantContext,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<T> {
  return client.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('rms.org_id', ${context.orgId}, true)`;
      await tx.$executeRaw`SELECT set_config('rms.branch_ids', ${context.branchIds.join(',')}, true)`;
      return fn(tx);
    },
    { timeout: options.timeoutMs ?? 15_000 },
  );
}

/**
 * Run `fn` in a transaction with the tenant context set for the duration.
 * `set_config(..., true)` is transaction-local, so it cannot leak across requests.
 */
export async function withTenant<T>(
  context: TenantContext,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return withTenantClient(prisma, context, fn);
}
