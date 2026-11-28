import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { CartUpdatedPayload, EventEnvelope } from '@rms/shared-types';
import type { Metrics } from '../core/metrics.js';
import { EventStreamConsumer, type EventStreamOptions } from '../core/event-stream.js';

export interface CartUpdateSink {
  onCartUpdated: (payload: CartUpdatedPayload) => void;
}

/** Narrow an envelope to a `cart.updated` payload, or `null` for other events. */
export function cartUpdateFromEnvelope(envelope: EventEnvelope): CartUpdatedPayload | null {
  if (envelope.type !== 'cart.updated') return null;
  return envelope.payload as CartUpdatedPayload;
}

/**
 * ADR-013 §4: `cart.updated` is delivered to the `voice-gateway-cart` consumer
 * group, which pushes `cart.delta` to the matching active voice session. This is
 * what keeps an open voice stream in sync with a visual tap on another device.
 * Independent group and connection; the gateway still has no database access.
 */
export class CartEventSubscriber {
  private readonly consumer: EventStreamConsumer;

  constructor(
    redis: Redis,
    private readonly metrics: Metrics,
    logger: Logger,
    options: EventStreamOptions,
    private readonly sink: CartUpdateSink,
  ) {
    this.consumer = new EventStreamConsumer(
      redis,
      logger,
      options,
      (envelope) => {
        const payload = cartUpdateFromEnvelope(envelope);
        if (!payload) return;
        this.sink.onCartUpdated(payload);
        this.metrics.inc('rms_voice_cart_updates_total', { type: 'pushed' });
      },
      (streamId, error) => {
        logger.warn({ err: error, streamId }, 'voice cart event skipped');
        this.metrics.inc('rms_voice_cart_updates_total', { type: 'invalid' });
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
