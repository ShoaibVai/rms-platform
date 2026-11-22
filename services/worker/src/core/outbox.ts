import type { Prisma } from '@rms/db';
import type { EventType } from '@rms/shared-types';
import { eventPayloadSchemas } from '@rms/shared-types';

export interface OutboxInput<K extends EventType = EventType> {
  aggregateType: string;
  aggregateId: string;
  eventType: K;
  branchId: string | null;
  payload: unknown;
}

/**
 * The worker's only writer of `outbox_events` (ADR-003). Mirrors the api's
 * events/ writer: validate against the shared zod schema, insert in the same
 * transaction as the domain effect, then let the relay publish it.
 */
export async function appendEvent(
  tx: Prisma.TransactionClient,
  input: OutboxInput,
): Promise<bigint> {
  const schema = eventPayloadSchemas[input.eventType];
  const parsed = schema.safeParse(input.payload);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`event ${input.eventType} payload invalid: ${issues}`);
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
