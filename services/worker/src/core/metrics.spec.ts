import { describe, expect, it } from 'vitest';
import { Metrics } from './metrics.js';

describe('Metrics registry', () => {
  it('renders counters, gauges and histogram buckets in Prometheus text format', () => {
    const metrics = new Metrics();
    metrics.inc('rms_worker_events_total', { consumer: 'inventory', outcome: 'processed' });
    metrics.inc('rms_worker_events_total', { consumer: 'inventory', outcome: 'processed' }, 2);
    metrics.setGauge('rms_outbox_pending', 7);
    metrics.observe('rms_worker_event_seconds', 0.03, { consumer: 'inventory' });
    metrics.observe('rms_worker_event_seconds', 0.7, { consumer: 'inventory' });

    const text = metrics.render();
    expect(text).toContain('# TYPE rms_worker_events_total counter');
    expect(text).toContain('rms_worker_events_total{consumer="inventory",outcome="processed"} 3');
    expect(text).toContain('rms_outbox_pending{} 7');
    expect(text).toContain('rms_worker_event_seconds_bucket{consumer="inventory",le="0.05"} 1');
    expect(text).toContain('rms_worker_event_seconds_bucket{consumer="inventory",le="1"} 2');
    expect(text).toContain('rms_worker_event_seconds_count{consumer="inventory"} 2');
  });

  it('escapes label values', () => {
    const metrics = new Metrics();
    metrics.inc('rms_worker_events_total', { consumer: 'a"b', outcome: 'x' });
    expect(metrics.render()).toContain('consumer="a\\"b"');
  });
});
