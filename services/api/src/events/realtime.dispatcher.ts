import { Injectable } from '@nestjs/common';
import { REALTIME_EVENT } from '@rms/shared-types';
import type { RealtimeEnvelope } from '@rms/shared-types';
import { targetsForEvent } from './event-routing.js';
import { RealtimeRegistry } from './realtime.registry.js';

/** Fan-out one committed event to every room that must see it (docs/contracts/02). */
@Injectable()
export class RealtimeDispatcher {
  constructor(private readonly registry: RealtimeRegistry) {}

  dispatch(envelope: RealtimeEnvelope): void {
    for (const target of targetsForEvent(envelope.type, envelope.branch_id, envelope.payload)) {
      this.registry.emit(target.namespace, target.room, envelope);
    }
  }

  /** Exposed for tests: the transport event name is part of the contract. */
  static readonly eventName = REALTIME_EVENT;
}
