import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export interface AuditInput {
  orgId: string;
  branchId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: Prisma.InputJsonValue | null;
  after?: Prisma.InputJsonValue | null;
  ip?: string | null;
}

/**
 * Append-only audit trail (TEC-09). Every mutation records actor, action and
 * before/after; the table has no UPDATE/DELETE grants for the runtime role.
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
        before: input.before ?? undefined,
        after: input.after ?? undefined,
        ip: input.ip ?? null,
      },
    });
  }
}
