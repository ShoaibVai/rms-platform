import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { isEventType } from '@rms/shared-types';
import type { RealtimeEnvelope } from '@rms/shared-types';
import { AppConfig } from '../config/app-config.service.js';
import { REDIS } from '../config/tokens.js';
import { AppLogger } from '../platform/logger.service.js';
import { EVENTS_DLQ, EVENTS_STREAM } from './outbox-relay.service.js';
import { RealtimeDispatcher } from './realtime.dispatcher.js';

/**
 * Redis Stream → Socket.IO bridge (ADR-003/ADR-002).
 *
 * Consumer-group ordering per branch is preserved; delivery is at-least-once, so
 * clients dedupe by envelope `id`. Poison messages go to the DLQ instead of
 * stalling the group.
 */
@Injectable()
export class SocketEmitterService implements OnModuleInit, OnModuleDestroy {
  private stream: Redis | null = null;
  private running = false;
  private readonly consumer = `api-${process.pid}-${randomUUID().slice(0, 8)}`;

  private get group(): string {
    return this.config.env.SOCKET_CONSUMER_GROUP;
  }

  constructor(
    private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly dispatcher: RealtimeDispatcher,
    private readonly logger: AppLogger,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.env.SOCKET_EMITTER_ENABLED) {
      this.logger.log('socket emitter disabled for this process');
      return;
    }
    this.stream = this.redis.duplicate();
    try {
      await this.stream.xgroup('CREATE', EVENTS_STREAM, this.group, '0', 'MKSTREAM');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('BUSYGROUP')) {
        this.logger.error({ err: error }, 'failed to create socket consumer group');
      }
    }
    this.running = true;
    await this.reclaimPending();
    void this.loop();
  }

  /**
   * Reclaim messages left pending by a crashed replica before consuming new ones, so
   * at-least-once delivery survives restarts (ADR-003).
   */
  private async reclaimPending(): Promise<void> {
    if (!this.stream) return;
    let cursor = '0-0';
    do {
      try {
        const [next, entries] = (await this.stream.xautoclaim(
          EVENTS_STREAM,
          this.group,
          this.consumer,
          60_000,
          cursor,
          'COUNT',
          100,
        )) as [string, Array<[string, string[]]>, string[]];

        for (const [streamId, fields] of entries) {
          await this.handle(streamId, fields);
        }
        cursor = next;
      } catch (error) {
        this.logger.warn({ err: error }, 'socket emitter reclaim failed');
        return;
      }
    } while (cursor !== '0-0');
  }

  async onModuleDestroy(): Promise<void> {
    this.running = false;
    if (this.stream) {
      await this.stream.quit().catch(() => undefined);
      this.stream = null;
    }
  }

  private async loop(): Promise<void> {
    while (this.running && this.stream) {
      try {
        const response = (await this.stream.xreadgroup(
          'GROUP',
          this.group,
          this.consumer,
          'COUNT',
          100,
          'BLOCK',
          1000,
          'STREAMS',
          EVENTS_STREAM,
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
        this.logger.error({ err: error }, 'socket emitter read failed');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  private async handle(streamId: string, fields: string[]): Promise<void> {
    if (!this.stream) return;
    const record: Record<string, string> = {};
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const key = fields[index];
      const value = fields[index + 1];
      if (key !== undefined && value !== undefined) record[key] = value;
    }

    try {
      const envelope = this.toEnvelope(record);
      this.dispatcher.dispatch(envelope);
      await this.stream.xack(EVENTS_STREAM, this.group, streamId);
    } catch (error) {
      this.logger.warn({ err: error, streamId }, 'malformed stream event moved to DLQ');
      await this.stream
        .xadd(
          EVENTS_DLQ,
          '*',
          'reason',
          'malformed',
          'stream_id',
          streamId,
          'raw',
          JSON.stringify(record),
        )
        .catch(() => undefined);
      await this.stream.xack(EVENTS_STREAM, this.group, streamId);
    }
  }

  private toEnvelope(record: Record<string, string>): RealtimeEnvelope {
    const type = record.type ?? '';
    if (!isEventType(type)) throw new Error(`unknown event type: ${type}`);
    const id = Number(record.id);
    if (!Number.isInteger(id) || id < 0) throw new Error('invalid event id');
    const occurredAt = record.occurred_at;
    if (!occurredAt) throw new Error('missing occurred_at');

    return {
      id,
      type,
      branch_id: record.branch_id ? record.branch_id : null,
      occurred_at: occurredAt,
      payload: JSON.parse(record.payload ?? '{}'),
    };
  }
}
