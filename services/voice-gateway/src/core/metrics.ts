/**
 * Minimal Prometheus registry for the voice funnel (NFR: voice_turn_latency,
 * active sessions, handoffs). Kept in-house to avoid another runtime dependency.
 */
export type Labels = Record<string, string>;

interface CounterSeries {
  name: string;
  labels: Labels;
  value: number;
}

interface GaugeSeries {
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

const DEFAULT_BUCKETS = [0.05, 0.1, 0.2, 0.3, 0.5, 0.8, 1, 1.3, 1.5, 2, 3, 5, 10];

function signature(name: string, labels: Labels): string {
  const keys = Object.keys(labels).sort();
  return `${name}{${keys.map((key) => `${key}="${labels[key] ?? ''}"`).join(',')}}`;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export class Metrics {
  private readonly counters = new Map<string, CounterSeries>();
  private readonly gauges = new Map<string, GaugeSeries>();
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

  addGauge(name: string, delta: number, labels: Labels = {}): void {
    const key = signature(name, labels);
    const existing = this.gauges.get(key);
    if (existing) existing.value += delta;
    else this.gauges.set(key, { name, labels, value: delta });
  }

  observe(name: string, value: number, labels: Labels = {}, buckets = DEFAULT_BUCKETS): void {
    const key = signature(name, labels);
    let series = this.histograms.get(key);
    if (!series) {
      series = {
        name,
        labels,
        buckets,
        counts: buckets.map(() => 0),
        sum: 0,
        count: 0,
      };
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
      lines.push(`# HELP ${name} RMS voice-gateway metric`);
      lines.push(`# TYPE ${name} ${type}`);
    };

    for (const series of this.counters.values()) {
      declare(series.name, 'counter');
      lines.push(
        `${series.name}{${Object.entries(series.labels)
          .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
          .join(',')}} ${series.value}`,
      );
    }
    for (const series of this.gauges.values()) {
      declare(series.name, 'gauge');
      lines.push(
        `${series.name}{${Object.entries(series.labels)
          .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
          .join(',')}} ${series.value}`,
      );
    }
    for (const series of this.histograms.values()) {
      declare(series.name, 'histogram');
      const labelEntries = Object.entries(series.labels)
        .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
        .join(',');
      const prefix = labelEntries ? `${labelEntries},` : '';
      series.buckets.forEach((bucket, index) => {
        lines.push(`${series.name}_bucket{${prefix}le="${bucket}"} ${series.counts[index] ?? 0}`);
      });
      lines.push(`${series.name}_bucket{${prefix}le="+Inf"} ${series.count}`);
      lines.push(`${series.name}_sum{${labelEntries}} ${series.sum}`);
      lines.push(`${series.name}_count{${labelEntries}} ${series.count}`);
    }
    return `${lines.join('\n')}\n`;
  }

  value(name: string, labels: Labels = {}): number | undefined {
    const key = signature(name, labels);
    return this.counters.get(key)?.value ?? this.gauges.get(key)?.value;
  }
}
