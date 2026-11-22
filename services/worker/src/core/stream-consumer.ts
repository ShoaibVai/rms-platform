import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { EventEnvelope } from '@rms/shared-types';
import type { Dedupe } from './dedupe.js';
import { deadLetter, newConsumerName } from './dlq.js';
import type { Metrics } from './metrics.js';
import { MalformedEventError, decodeEnvelope, fieldsToRecord, EVENTS_STREAM } from './stream.js';

export interface ConsumerContext {
  logger: Logger;
  metrics: Metrics;
}

export interface ConsumerDefinition {
  /** Stable name used for metrics and the dedupe key. */
  name: string;
  /** Redis consumer group; one per consumer so progress is independent. */
  group: string;
  handle: (envelope: EventEnvelope, context: ConsumerContext) => Promise<void>;
}

export interface StreamConsumerOptions {
  blockMs: number;
  claimIdleMs: number;
  maxAttempts: number;
  /** `$` for live-only first boot, `0` to replay history (tests/backfill). */
  startId: '$' | '0';
}

/**
 * One consumer group per consumer (ADR-003). At-least-once + idempotent by
 * event id; exhausted deliveries go to the DLQ and are acknowledged so one
 * poison event cannot stall the group.
 */
export class StreamConsumer {
  private reader: Redis | null = null;
  private running = false;
  private pendingGaugeCounter = 0;
  private readonly consumerName: string;

  constructor(
    private readonly redis: Redis,
    private readonly metrics: Metrics,
    private readonly dedupe: Dedupe,
    private readonly definition: ConsumerDefinition,
    private readonly options: StreamConsumerOptions,
    private readonly logger: Logger,
  ) {
    this.consumerName = newConsumerName(definition.name);
  }

  get name(): string {
    return this.definition.name;
  }

  async start(): Promise<void> {
    this.reader = this.redis.duplicate();
    await this.ensureGroup();
    this.running = true;
    this.logger.info(
      {
        consumer: this.definition.name,
        group: this.definition.group,
        consumerName: this.consumerName,
      },
      'stream consumer started',
    );
    await this.reclaim();
    void this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reader) {
      await this.reader.quit().catch(() => undefined);
      this.reader = null;
    }
  }

  private async ensureGroup(): Promise<void> {
    if (!this.reader) return;
    try {
      await this.reader.xgroup(
        'CREATE',
        EVENTS_STREAM,
        this.definition.group,
        this.options.startId,
        'MKSTREAM',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('BUSYGROUP')) {
        throw new Error(`failed to create consumer group ${this.definition.group}: ${message}`);
      }
    }
  }

  private async reclaim(): Promise<void> {
    if (!this.reader) return;
    let cursor = '0-0';
    do {
      try {
        const [next, entries] = (await this.reader.xautoclaim(
          EVENTS_STREAM,
          this.definition.group,
          this.consumerName,
          this.options.claimIdleMs,
          cursor,
          'COUNT',
          100,
        )) as [string, Array<[string, string[]]>, string[]];
        for (const [streamId, fields] of entries) {
          await this.handleEntry(streamId, fields);
        }
        cursor = next;
      } catch (error) {
        this.logger.warn({ err: error, consumer: this.name }, 'stream reclaim failed');
        return;
      }
    } while (cursor !== '0-0');
  }

  private async loop(): Promise<void> {
    while (this.running && this.reader) {
      try {
        const response = (await this.reader.xreadgroup(
          'GROUP',
          this.definition.group,
          this.consumerName,
          'COUNT',
          20,
          'BLOCK',
          this.options.blockMs,
          'STREAMS',
          EVENTS_STREAM,
          '>',
        )) as Array<[string, Array<[string, string[]]>]> | null;

        if (response) {
          for (const [, entries] of response) {
            for (const [streamId, fields] of entries) {
              await this.handleEntry(streamId, fields);
            }
          }
        }
        await this.refreshLag();
      } catch (error) {
        if (!this.running) return;
        this.logger.error({ err: error, consumer: this.name }, 'stream read failed');
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  private async refreshLag(): Promise<void> {
    if (!this.reader) return;
    this.pendingGaugeCounter += 1;
    if (this.pendingGaugeCounter % 25 !== 0) return;
    try {
      const pending = (await this.reader.xpending(EVENTS_STREAM, this.definition.group)) as [
        number,
        string | null,
        string | null,
        Array<[string, number]>,
      ];
      this.metrics.setGauge('rms_stream_pending', Number(pending[0] ?? 0), {
        consumer: this.name,
      });
      const length = await this.reader.xlen(EVENTS_STREAM);
      this.metrics.setGauge('rms_stream_length', length);
    } catch {
      // metrics only
    }
  }

  /** Public so the consumer can be exercised against a real ephemeral Redis. */
  async handleEntry(streamId: string, fields: string[]): Promise<void> {
    if (!this.reader) return;
    const record = fieldsToRecord(fields);

    let envelope: EventEnvelope;
    try {
      envelope = decodeEnvelope(record);
    } catch (error) {
      const reason = error instanceof MalformedEventError ? 'malformed' : 'malformed';
      this.metrics.inc('rms_worker_events_total', { consumer: this.name, outcome: 'poison' });
      await deadLetter(this.redis, this.metrics, this.logger, {
        consumer: this.name,
        streamId,
        reason,
        error: error instanceof Error ? error.message : String(error),
        raw: record,
      });
      await this.ack(streamId);
      return;
    }

    const acquired = await this.dedupe.acquire(this.name, envelope.id);
    if (!acquired) {
      this.metrics.inc('rms_worker_events_total', { consumer: this.name, outcome: 'duplicate' });
      await this.ack(streamId);
      return;
    }

    for (let attempt = 1; attempt <= this.options.maxAttempts; attempt += 1) {
      const started = performance.now();
      try {
        await this.definition.handle(envelope, { logger: this.logger, metrics: this.metrics });
        const seconds = (performance.now() - started) / 1_000;
        this.metrics.observe('rms_worker_event_seconds', seconds, { consumer: this.name });
        this.metrics.inc('rms_worker_events_total', { consumer: this.name, outcome: 'processed' });
        await this.dedupe.complete(this.name, envelope.id);
        await this.ack(streamId);
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          { err: error, consumer: this.name, eventId: envelope.id, type: envelope.type, attempt },
          'event handler failed',
        );
        if (attempt < this.options.maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        } else {
          this.metrics.inc('rms_worker_events_total', {
            consumer: this.name,
            outcome: 'failed',
          });
          await deadLetter(this.redis, this.metrics, this.logger, {
            consumer: this.name,
            streamId,
            reason: 'handler_failed',
            error: message,
            raw: record,
          });
          await this.dedupe.release(this.name, envelope.id);
          await this.ack(streamId);
        }
      }
    }
  }

  private async ack(streamId: string): Promise<void> {
    if (!this.reader) return;
    await this.reader
      .xack(EVENTS_STREAM, this.definition.group, streamId)
      .catch((error: unknown) => {
        this.logger.warn({ err: error, streamId, consumer: this.name }, 'xack failed');
      });
  }
}
