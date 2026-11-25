import { Injectable } from '@nestjs/common';
import type { EventType } from '@rms/shared-types';
import { eventPayloadSchemas } from '@rms/shared-types';
import { outboxEvents } from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import { badRequest } from '../platform/problems.js';

export interface OutboxInput<K extends EventType = EventType> {
  aggregateType: string;
  aggregateId: string;
  eventType: K;
  branchId: string | null;
  payload: unknown;
}

/**
 * The only writer of `outbox_events` (ADR-003, AGENTS §5A).
 *
 * Must be called with the **same transaction client** as the domain write, so the
 * event and the state change commit atomically. Payloads are zod-validated first:
 * a malformed event is rejected here rather than poisoning every consumer.
 *
 * ADR-011: there is one transaction surface — the Drizzle `Transaction` that
 * `TenantService.drizzleTransactionFor` provides.
 */
@Injectable()
export class OutboxService {
  async appendDrizzle(tx: Transaction, input: OutboxInput): Promise<bigint> {
    const parsed = this.validate(input);
    const [row] = await tx
      .insert(outboxEvents)
      .values({
        branchId: input.branchId,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        eventType: input.eventType,
        payload: parsed,
      })
      .returning({ id: outboxEvents.id });
    if (!row) throw new Error('outbox insert returned no row');
    return BigInt(row.id);
  }

  private validate(input: OutboxInput): unknown {
    const schema = eventPayloadSchemas[input.eventType];
    const parsed = schema.safeParse(input.payload);
    if (!parsed.success) {
      throw badRequest(`Event ${input.eventType} payload failed validation`, {
        event_type: input.eventType,
        errors: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    return parsed.data;
  }
}

/** JSON cannot carry bigint; `outbox_events.id` fits in a JS number for centuries. */
export function eventCursor(id: bigint): number {
  return Number(id);
}
