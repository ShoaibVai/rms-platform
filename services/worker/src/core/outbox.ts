import { outboxEvents } from '@rms/db/drizzle';
import type { Transaction } from './db.js';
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
export async function appendEvent(tx: Transaction, input: OutboxInput): Promise<number> {
  const schema = eventPayloadSchemas[input.eventType];
  const parsed = schema.safeParse(input.payload);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`event ${input.eventType} payload invalid: ${issues}`);
  }

  const [row] = await tx
    .insert(outboxEvents)
    .values({
      branchId: input.branchId,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      eventType: input.eventType,
      payload: parsed.data,
    })
    .returning({ id: outboxEvents.id });
  if (!row) throw new Error('outbox insert returned no row');
  return row.id;
}
