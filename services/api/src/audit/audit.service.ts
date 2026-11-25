import { Injectable } from '@nestjs/common';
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
 * ADR-011: one transaction surface. Callers must write the audit row in the *same*
 * transaction as the mutation, so a rolled-back write never leaves an audit trail.
 */
@Injectable()
export class AuditService {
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
