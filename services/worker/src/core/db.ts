import { createPrismaClient } from '@rms/db';
import type { Prisma, PrismaClient } from '@rms/db';
import { z } from 'zod';

/**
 * Worker DB access. The runtime role is `rms_app` (no BYPASSRLS), so every
 * tenant table read/write runs inside `withBranchTenant`. The event envelope
 * carries only `branch_id`; `rms_branch_scope` (migration 0004) returns the
 * owning org for that one branch and nothing else.
 */
export function createDatabase(): PrismaClient {
  return createPrismaClient();
}

const branchScopeSchema = z.object({
  org_id: z.string().uuid(),
  branch_id: z.string().uuid(),
  locale: z.string(),
  currency: z.string(),
  timezone: z.string(),
  voice_config: z.record(z.unknown()).default({}),
  name: z.string(),
});

export interface BranchScope {
  orgId: string;
  branchId: string;
  locale: string;
  currency: string;
  timezone: string;
  voiceConfig: Record<string, unknown>;
  name: string;
}

export class UnknownBranchError extends Error {
  constructor(branchId: string) {
    super(`branch ${branchId} is not active or does not exist`);
    this.name = 'UnknownBranchError';
  }
}

export async function resolveBranchScope(
  prisma: PrismaClient,
  branchId: string,
): Promise<BranchScope> {
  const rows = await prisma.$queryRaw<Array<{ scope: unknown }>>`
    SELECT rms_branch_scope(${branchId}::uuid) AS scope
  `;
  const parsed = branchScopeSchema.safeParse(rows[0]?.scope);
  if (!parsed.success) throw new UnknownBranchError(branchId);
  return {
    orgId: parsed.data.org_id,
    branchId: parsed.data.branch_id,
    locale: parsed.data.locale,
    currency: parsed.data.currency,
    timezone: parsed.data.timezone,
    voiceConfig: parsed.data.voice_config,
    name: parsed.data.name,
  };
}

/** Run a tenant-scoped transaction for one branch (ADR-004). */
export async function withBranchTenant<T>(
  prisma: PrismaClient,
  branchId: string,
  fn: (tx: Prisma.TransactionClient, scope: BranchScope) => Promise<T>,
): Promise<T> {
  const scope = await resolveBranchScope(prisma, branchId);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('rms.org_id', ${scope.orgId}, true)`;
      await tx.$executeRaw`SELECT set_config('rms.branch_ids', ${scope.branchId}, true)`;
      return fn(tx, scope);
    },
    { timeout: 20_000 },
  );
}
