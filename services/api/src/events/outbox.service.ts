import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { EventType } from '@rms/shared-types';
import { eventPayloadSchemas } from '@rms/shared-types';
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
 */
@Injectable()
export class OutboxService {
  async append(tx: Prisma.TransactionClient, input: OutboxInput): Promise<bigint> {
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

    const row = await tx.outboxEvent.create({
      data: {
        branchId: input.branchId,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        eventType: input.eventType,
        payload: parsed.data as Prisma.InputJsonValue,
      },
      select: { id: true },
    });

    return row.id;
  }
}

/** JSON cannot carry bigint; `outbox_events.id` fits in a JS number for centuries. */
export function eventCursor(id: bigint): number {
  return Number(id);
}
