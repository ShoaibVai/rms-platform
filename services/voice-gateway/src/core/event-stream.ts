import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { eventEnvelopeSchema, eventPayloadSchemas, isEventType } from '@rms/shared-types';
import type { EventEnvelope } from '@rms/shared-types';

export interface EventStreamOptions {
  group: string;
  consumerName: string;
  stream: string;
}

export type EventStreamHandler = (
  envelope: EventEnvelope,
  streamId: string,
) => void | Promise<void>;
export type EventStreamErrorHandler = (streamId: string, error: unknown) => void;

function fieldsToRecord(fields: string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const key = fields[index];
    const value = fields[index + 1];
    if (key !== undefined && value !== undefined) record[key] = value;
  }
  return record;
}

/**
 * Parse one Redis Stream entry into a typed event envelope (ADR-003).
 *
 * Returns `null` for an unknown type, a non-numeric outbox id, malformed JSON
 * or a payload that fails its zod schema — callers treat that as a poison entry
 * and ack it rather than blocking the group.
 */
export function parseEventEnvelope(record: Record<string, string>): EventEnvelope | null {
  const type = record.type ?? '';
  if (!isEventType(type)) return null;
  const id = Number(record.id);
  if (!Number.isInteger(id)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(record.payload ?? '{}');
  } catch {
    return null;
  }
  const envelope = eventEnvelopeSchema.safeParse({
    id,
    type,
    branch_id: record.branch_id ? record.branch_id : null,
    occurred_at: record.occurred_at,
    payload,
  });
  if (!envelope.success) return null;
  const typed = eventPayloadSchemas[type].safeParse(payload);
  if (!typed.success) return null;
  return { ...envelope.data, payload: typed.data } as EventEnvelope;
}

/**
 * Redis Streams consumer-group reader shared by the gateway's subscribers.
 *
 * Each subscriber gets its own group (`voice-gateway-menu`, `voice-gateway-cart`)
 * and its own duplicated connection, so a slow handler cannot stall the other
 * feed. The gateway has no database access; this only reads the event stream.
 */
export class EventStreamConsumer {
  private reader: Redis | null = null;
  private running = false;

  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
    private readonly options: EventStreamOptions,
    private readonly onEvent: EventStreamHandler,
    private readonly onError: EventStreamErrorHandler,
  ) {}

  async start(): Promise<void> {
    this.reader = this.redis.duplicate();
    try {
      await this.reader.xgroup('CREATE', this.options.stream, this.options.group, '$', 'MKSTREAM');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('BUSYGROUP')) throw error;
    }
    this.running = true;
    void this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reader) {
      await this.reader.quit().catch(() => undefined);
      this.reader = null;
    }
  }

  private async loop(): Promise<void> {
    while (this.running && this.reader) {
      try {
        const response = (await this.reader.xreadgroup(
          'GROUP',
          this.options.group,
          this.options.consumerName,
          'COUNT',
          50,
          'BLOCK',
          1_000,
          'STREAMS',
          this.options.stream,
          '>',
        )) as Array<[string, Array<[string, string[]]>]> | null;
        if (!response) continue;
        for (const [, entries] of response) {
          for (const [streamId, fields] of entries) {
            await this.handle(streamId, fields);
          }
        }
      } catch (error) {
        if (!this.running) return;
        this.logger.warn(
          { err: error, group: this.options.group },
          'voice event stream read failed',
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  private async handle(streamId: string, fields: string[]): Promise<void> {
    if (!this.reader) return;
    try {
      const envelope = parseEventEnvelope(fieldsToRecord(fields));
      if (!envelope) {
        this.onError(streamId, new Error('unparseable event'));
        return;
      }
      await this.onEvent(envelope, streamId);
    } catch (error) {
      this.onError(streamId, error);
    } finally {
      await this.reader
        .xack(this.options.stream, this.options.group, streamId)
        .catch(() => undefined);
    }
  }
}
