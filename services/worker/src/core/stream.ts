import { z } from 'zod';
import type { EventEnvelope, EventType } from '@rms/shared-types';
import { eventEnvelopeSchema, eventPayloadSchemas, isEventType } from '@rms/shared-types';

export const EVENTS_STREAM = 'rms:events';
export const EVENTS_DLQ = 'rms:events:dlq';

export function fieldsToRecord(fields: string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const key = fields[index];
    const value = fields[index + 1];
    if (key !== undefined && value !== undefined) record[key] = value;
  }
  return record;
}

export class MalformedEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedEventError';
  }
}

/**
 * Parse the relay's stream fields into the documented envelope. Both the
 * envelope and the per-type payload are validated before any handler runs, so a
 * poisoned outbox row cannot reach a consumer (AGENTS §6, security doc §6).
 */
export function decodeEnvelope(record: Record<string, string>): EventEnvelope {
  const type = record.type ?? '';
  if (!isEventType(type)) throw new MalformedEventError(`unknown event type: ${type || '<empty>'}`);

  const rawId = Number(record.id);
  if (!Number.isInteger(rawId) || rawId < 0) throw new MalformedEventError('invalid event id');

  let payload: unknown;
  try {
    payload = JSON.parse(record.payload ?? '{}');
  } catch {
    throw new MalformedEventError('payload is not valid JSON');
  }

  const envelope = eventEnvelopeSchema.safeParse({
    id: rawId,
    type,
    branch_id: record.branch_id ? record.branch_id : null,
    occurred_at: record.occurred_at,
    payload,
  });
  if (!envelope.success) {
    throw new MalformedEventError(
      `invalid envelope: ${envelope.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  }

  const parsedPayload = eventPayloadSchemas[type as EventType].safeParse(payload);
  if (!parsedPayload.success) {
    throw new MalformedEventError(
      `invalid ${type} payload: ${parsedPayload.error.issues
        .map((issue) => issue.path.join('.'))
        .join(', ')}`,
    );
  }

  return { ...envelope.data, payload: parsedPayload.data } as EventEnvelope;
}

export const streamRecordSchema = z.record(z.string());
