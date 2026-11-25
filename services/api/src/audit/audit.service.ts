import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { auditLogs } from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';

export interface AuditInput {
  orgId: string;
  branchId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

/**
 * Append-only audit trail (TEC-09). Every mutation records actor, action and
 * before/after; the table has no UPDATE/DELETE grants for the runtime role.
 *
 * Both transaction surfaces are supported during the ADR-011 cutover: Prisma
 * until a module is ported, Drizzle afterwards. Callers must write the audit row
 * in the *same* transaction as the mutation.
 */
@Injectable()
export class AuditService {
  async record(tx: Prisma.TransactionClient, input: AuditInput): Promise<void> {
    await tx.auditLog.create({
      data: {
        orgId: input.orgId,
        branchId: input.branchId ?? null,
        actorId: input.actorId ?? null,
        actorRole: input.actorRole ?? null,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId ?? null,
        before: (input.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (input.after ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: input.ip ?? null,
      },
    });
  }

  /** Drizzle transaction variant (same row shape, same transaction as the write). */
  async recordDrizzle(tx: Transaction, input: AuditInput): Promise<void> {
    await tx.insert(auditLogs).values({
      orgId: input.orgId,
      branchId: input.branchId ?? null,
      actorId: input.actorId ?? null,
      actorRole: input.actorRole ?? null,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId ?? null,
      before: input.before ?? null,
      after: input.after ?? null,
      ip: input.ip ?? null,
    });
  }
}
