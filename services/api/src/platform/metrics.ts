/**
 * Minimal Prometheus registry for the API process (no extra dependency; mirrors
 * the worker/voice-gateway registries).
 *
 * Documented series (AGENTS §5D, infra/prometheus.yml):
 * - `socket_delivery_seconds` histogram: commit → Socket.IO dispatch.
 * - `socket_delivery_total` counter, labelled by namespace.
 */
export type Labels = Record<string, string>;

interface Series {
  name: string;
  labels: Labels;
  value: number;
}

interface HistogramSeries {
  name: string;
  labels: Labels;
  buckets: number[];
  counts: number[];
  sum: number;
  count: number;
}

/** 300 ms is the KDS budget; keep most buckets below and around it. */
const DELIVERY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.45, 0.75, 1, 2.5];

function signature(name: string, labels: Labels): string {
  const keys = Object.keys(labels).sort();
  return `${name}{${keys.map((key) => `${key}="${labels[key] ?? ''}"`).join(',')}}`;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export class Metrics {
  private readonly counters = new Map<string, Series>();
  private readonly gauges = new Map<string, Series>();
  private readonly histograms = new Map<string, HistogramSeries>();

  inc(name: string, labels: Labels = {}, delta = 1): void {
    const key = signature(name, labels);
    const existing = this.counters.get(key);
    if (existing) existing.value += delta;
    else this.counters.set(key, { name, labels, value: delta });
  }

  setGauge(name: string, value: number, labels: Labels = {}): void {
    this.gauges.set(signature(name, labels), { name, labels, value });
  }

  observe(name: string, value: number, labels: Labels = {}, buckets = DELIVERY_BUCKETS): void {
    const key = signature(name, labels);
    let series = this.histograms.get(key);
    if (!series) {
      series = { name, labels, buckets, counts: buckets.map(() => 0), sum: 0, count: 0 };
      this.histograms.set(key, series);
    }
    series.sum += value;
    series.count += 1;
    series.buckets.forEach((bucket, index) => {
      if (value <= bucket) series.counts[index] = (series.counts[index] ?? 0) + 1;
    });
  }

  render(): string {
    const lines: string[] = [];
    const declared = new Set<string>();

    const declare = (name: string, type: string): void => {
      if (declared.has(name)) return;
      declared.add(name);
      lines.push(`# HELP ${name} RMS API metric`);
      lines.push(`# TYPE ${name} ${type}`);
    };

    const labelText = (labels: Labels): string =>
      Object.entries(labels)
        .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
        .join(',');

    for (const series of this.counters.values()) {
      declare(series.name, 'counter');
      lines.push(`${series.name}{${labelText(series.labels)}} ${series.value}`);
    }
    for (const series of this.gauges.values()) {
      declare(series.name, 'gauge');
      lines.push(`${series.name}{${labelText(series.labels)}} ${series.value}`);
    }
    for (const series of this.histograms.values()) {
      declare(series.name, 'histogram');
      const labels = labelText(series.labels);
      const prefix = labels ? `${labels},` : '';
      series.buckets.forEach((bucket, index) => {
        lines.push(`${series.name}_bucket{${prefix}le="${bucket}"} ${series.counts[index] ?? 0}`);
      });
      lines.push(`${series.name}_bucket{${prefix}le="+Inf"} ${series.count}`);
      lines.push(`${series.name}_sum{${labels}} ${series.sum}`);
      lines.push(`${series.name}_count{${labels}} ${series.count}`);
    }

    return `${lines.join('\n')}\n`;
  }

  /** Test helper: current value of a counter/gauge series. */
  value(name: string, labels: Labels = {}): number | undefined {
    const key = signature(name, labels);
    return this.counters.get(key)?.value ?? this.gauges.get(key)?.value;
  }

  /** Test helper: drop every series so a spec starts from a clean registry. */
  reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.histograms.clear();
  }
}

/** Process-wide registry: both entrypoints and the dispatcher share it. */
export const apiMetrics = new Metrics();
