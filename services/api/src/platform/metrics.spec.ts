import { beforeEach, describe, expect, it } from 'vitest';
import { Metrics } from './metrics.js';

describe('API Prometheus registry', () => {
  let metrics: Metrics;

  beforeEach(() => {
    metrics = new Metrics();
  });

  it('renders counters, gauges and histogram buckets in the text format', () => {
    metrics.inc('socket_delivery_total', { namespace: '/kds' }, 2);
    metrics.setGauge('rms_outbox_pending', 7);
    metrics.observe('socket_delivery_seconds', 0.12, { namespace: '/kds' });
    metrics.observe('socket_delivery_seconds', 0.4, { namespace: '/kds' });

    const text = metrics.render();
    expect(text).toContain('# TYPE socket_delivery_total counter');
    expect(text).toContain('socket_delivery_total{namespace="/kds"} 2');
    expect(text).toContain('# TYPE socket_delivery_seconds histogram');
    expect(text).toContain('socket_delivery_seconds_bucket{namespace="/kds",le="0.1"} 0');
    expect(text).toContain('socket_delivery_seconds_bucket{namespace="/kds",le="0.2"} 1');
    expect(text).toContain('socket_delivery_seconds_bucket{namespace="/kds",le="0.45"} 2');
    expect(text).toContain('socket_delivery_seconds_bucket{namespace="/kds",le="+Inf"} 2');
    expect(text).toContain('socket_delivery_seconds_count{namespace="/kds"} 2');
    expect(text).toContain('socket_delivery_seconds_sum{namespace="/kds"} 0.52');
    expect(text).toContain('rms_outbox_pending{} 7');
  });

  it('escapes label values', () => {
    metrics.inc('socket_delivery_total', { namespace: 'a"b\\c' });
    expect(metrics.render()).toContain('socket_delivery_total{namespace="a\\"b\\\\c"} 1');
  });
});
