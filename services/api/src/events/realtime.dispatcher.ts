import { Injectable } from '@nestjs/common';
import { REALTIME_EVENT } from '@rms/shared-types';
import type { RealtimeEnvelope } from '@rms/shared-types';
import { apiMetrics } from '../platform/metrics.js';
import { targetsForEvent } from './event-routing.js';
import { RealtimeRegistry } from './realtime.registry.js';

/** Fan-out one committed event to every room that must see it (docs/contracts/02). */
@Injectable()
export class RealtimeDispatcher {
  constructor(private readonly registry: RealtimeRegistry) {}

  dispatch(envelope: RealtimeEnvelope): void {
    const committedAt = Date.parse(envelope.occurred_at);
    const targets = targetsForEvent(envelope.type, envelope.branch_id, envelope.payload);
    for (const target of targets) {
      this.registry.emit(target.namespace, target.room, envelope);
      // AGENTS §5D budget: commit → socket delivery p99 < 300 ms. The outbox row's
      // occurred_at is written in the same transaction as the domain change.
      apiMetrics.inc('socket_delivery_total', { namespace: target.namespace });
      if (Number.isFinite(committedAt)) {
        apiMetrics.observe(
          'socket_delivery_seconds',
          Math.max(0, Date.now() - committedAt) / 1000,
          {
            namespace: target.namespace,
          },
        );
      }
    }
  }

  /** Exposed for tests: the transport event name is part of the contract. */
  static readonly eventName = REALTIME_EVENT;
}
