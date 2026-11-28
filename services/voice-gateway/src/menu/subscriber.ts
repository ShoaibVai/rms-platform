import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Metrics } from '../core/metrics.js';
import { EventStreamConsumer, type EventStreamOptions } from '../core/event-stream.js';

export interface MenuUpdateSink {
  onSoldOut: (
    branchId: string,
    item: { menu_item_id: string; name: string; suggestions: string[] },
  ) => void;
  onRestored: (branchId: string, item: { menu_item_id: string }) => void;
}

/**
 * `item.sold_out` / `item.restored` refresh for active sessions
 * (docs/contracts/02 §3, UI-18). Independent consumer group; no DB access.
 */
export class MenuEventSubscriber {
  private readonly consumer: EventStreamConsumer;

  constructor(
    redis: Redis,
    private readonly metrics: Metrics,
    logger: Logger,
    options: EventStreamOptions,
    private readonly sink: MenuUpdateSink,
  ) {
    this.consumer = new EventStreamConsumer(
      redis,
      logger,
      options,
      (envelope) => {
        if (!envelope.branch_id) return;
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
      },
      (streamId, error) => {
        logger.warn({ err: error, streamId }, 'voice menu event skipped');
        this.metrics.inc('rms_voice_menu_updates_total', { type: 'invalid' });
      },
    );
  }

  start(): Promise<void> {
    return this.consumer.start();
  }

  stop(): Promise<void> {
    return this.consumer.stop();
  }
}
