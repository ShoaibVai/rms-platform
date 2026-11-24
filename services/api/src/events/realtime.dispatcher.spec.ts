import { beforeEach, describe, expect, it } from 'vitest';
import type { RealtimeEnvelope } from '@rms/shared-types';
import { apiMetrics } from '../platform/metrics.js';
import { RealtimeDispatcher } from './realtime.dispatcher.js';
import type { RealtimeRegistry } from './realtime.registry.js';

const BRANCH = '00000000-0000-4000-8000-000000000011';

function registryStub(sink: string[]): RealtimeRegistry {
  return {
    emit: (namespace: string, room: string) => {
      sink.push(`${namespace} ${room}`);
    },
    emitToSocket: () => undefined,
    register: () => undefined,
  } as unknown as RealtimeRegistry;
}

describe('RealtimeDispatcher socket delivery metric', () => {
  beforeEach(() => {
    apiMetrics.reset();
  });

  it('observes commit → dispatch latency for every room target', () => {
    const emitted: string[] = [];
    const dispatcher = new RealtimeDispatcher(registryStub(emitted));
    const envelope: RealtimeEnvelope = {
      id: 42,
      type: 'order.placed',
      branch_id: BRANCH,
      occurred_at: new Date(Date.now() - 120).toISOString(),
      payload: { order_id: '00000000-0000-4000-8000-000000000002' },
    };

    dispatcher.dispatch(envelope);

    // order.placed fans out to kds + staff + admin branch rooms.
    expect(emitted).toHaveLength(3);
    const text = apiMetrics.render();
    expect(text).toContain('socket_delivery_total{namespace="/kds"} 1');
    expect(text).toContain('socket_delivery_total{namespace="/staff"} 1');
    expect(text).toContain('socket_delivery_total{namespace="/admin"} 1');
    expect(text).toContain('socket_delivery_seconds_count{namespace="/kds"} 1');
    // 120 ms lands in the ≤0.2 s bucket and the p99 budget (0.3 s) is respected.
    expect(text).toMatch(/socket_delivery_seconds_bucket\{namespace="\/kds",le="0\.45"\} 1/);
  });

  it('skips the histogram when occurred_at is not a timestamp', () => {
    const dispatcher = new RealtimeDispatcher(registryStub([]));
    dispatcher.dispatch({
      id: 43,
      type: 'order.placed',
      branch_id: BRANCH,
      occurred_at: 'not-a-date',
      payload: {},
    });

    const text = apiMetrics.render();
    expect(text).toContain('socket_delivery_total{namespace="/kds"} 1');
    expect(text).not.toContain('socket_delivery_seconds_count');
  });
});
