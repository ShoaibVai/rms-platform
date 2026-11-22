import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { eventEnvelopeSchema, eventPayloadSchemas, isEventType } from '@rms/shared-types';
import type { EventEnvelope } from '@rms/shared-types';
import type { Metrics } from '../core/metrics.js';

export interface MenuUpdateSink {
  onSoldOut: (
    branchId: string,
    item: { menu_item_id: string; name: string; suggestions: string[] },
  ) => void;
  onRestored: (branchId: string, item: { menu_item_id: string }) => void;
}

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
 * `item.sold_out` / `item.restored` refresh for active sessions
 * (docs/contracts/02 §3, UI-18). Independent consumer group; no DB access.
 */
export class MenuEventSubscriber {
  private reader: Redis | null = null;
  private running = false;
  private readonly consumer: string;

  constructor(
    private readonly redis: Redis,
    private readonly metrics: Metrics,
    private readonly logger: Logger,
    private readonly options: { group: string; consumerName: string; stream: string },
    private readonly sink: MenuUpdateSink,
  ) {
    this.consumer = options.consumerName;
  }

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
          this.consumer,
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
        this.logger.warn({ err: error }, 'voice menu subscriber read failed');
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  private async handle(streamId: string, fields: string[]): Promise<void> {
    if (!this.reader) return;
    const record = fieldsToRecord(fields);
    try {
      const envelope = this.parse(record);
      if (envelope && envelope.branch_id) {
        if (envelope.type === 'item.sold_out') {
          this.sink.onSoldOut(
            envelope.branch_id,
            envelope.payload as {
              menu_item_id: string;
              name: string;
              suggestions: string[];
            },
          );
          this.metrics.inc('rms_voice_menu_updates_total', { type: 'sold_out' });
        } else if (envelope.type === 'item.restored') {
          this.sink.onRestored(envelope.branch_id, envelope.payload as { menu_item_id: string });
          this.metrics.inc('rms_voice_menu_updates_total', { type: 'restored' });
        }
      }
    } catch (error) {
      this.logger.warn({ err: error, streamId }, 'voice menu event skipped');
      this.metrics.inc('rms_voice_menu_updates_total', { type: 'invalid' });
    } finally {
      await this.reader
        .xack(this.options.stream, this.options.group, streamId)
        .catch(() => undefined);
    }
  }

  private parse(record: Record<string, string>): EventEnvelope | null {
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
}
