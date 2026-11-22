# 01 — Capacity Model & NFR Mapping

## 1. Spec NFRs → measurable SLOs

| Spec requirement | SLO (p99 unless noted) | Measured at | Alert threshold |
|---|---|---|---|
| Menu load < 1.5 s on 3G | TTFB < 400 ms + static assets CDN-cached; menu JSON < 250 KB gzip | nginx + RUM (`PerformanceResourceTiming`) | p99 > 1.2 s for 5 min |
| Voice response < 1.5 s after end of speech | Perceived first-audio ≤ 1.3 s (budget in voice doc §4) | voice-gateway per-turn trace | p99 > 1.5 s for 5 min |
| KDS ticket latency < 500 ms | Commit→socket-delivered ≤ 300 ms (LAN) | `socket_delivery_seconds` histogram | p99 > 450 ms |
| 99.9% uptime | Monthly error-budget burn (SLO: 43.8 min/month) | Blackbox probes + synthetics | 25% burn in 1 h |
| Degraded mode | Ordering + KDS continue through 10 min WAN outage | Chaos test (network cut) in staging | manual gate |

## 2. Capacity model

### Reference branch (mid-size, from spec persona assumptions)

| Metric | Peak hour | Daily |
|---|---|---|
| Covers | 90 | 300 |
| Orders | 60/hr (1 per min) | 200 |
| Order lines | 150/hr | 500 |
| Concurrent guest sessions | 120 (≈ tables × seats sharing) | — |
| KDS screens | 6 | — |
| Staff devices | 8 | — |

### Per-event load (peak): ~5 events/s per branch (order + line + bump + menu deltas). Trivial for the event bus; the design constraint is **fan-out and sockets**, not throughput.

### Cloud org at 100 branches (worst-case lunch peak ×3 safety)

| Resource | Load | Provision | Notes |
|---|---|---|---|
| api replicas | ~600 sockets/branch peak → 60k sockets total | 4–6 pods (16k sockets/pod ceiling) + HPA | Socket.IO + Redis adapter; CPU-bound only at checkout bursts |
| Postgres | ~1.5k tx/s peak, 200 GB/yr (orders+events+audit) | primary (4 vCPU) + read replica | Reports hit replica; monthly partition candidates: `order_events`, `inventory_movements`, `audit_logs` |
| Redis | streams + queues + 60k socket rooms | cluster, 3 GB | mostly idle; queues burst at close-of-day |
| voice-gateway | 5% of guest sessions use voice concurrently → 600 streams | 4 pods (150 streams/pod) | STT/TTS are the real bottleneck — provider-side concurrency negotiated |
| worker | printing 200/hr/branch, notifications, rollups | 2 pods, queue-depth HPA | ESC/POS print ~1 s |

On-prem single branch: the full stack idles under 2 GB RAM; mini-PC (8 GB) leaves 4× headroom at peak.

## 3. Performance budgets (end-to-end)

```mermaid
flowchart LR
    A["Guest taps order<br/>0 ms"] --> B["PWA POST /g/orders<br/>≤ 150 ms"]
    B --> C["api tx commit<br/>≤ 80 ms"]
    C --> D["outbox relay<br/>≤ 200 ms (poll)"]
    D --> E["socket delivery KDS<br/>≤ 300 ms"]
    E --> F["KOT print dispatched<br/>≤ 600 ms"]
```
Total budget: guest confirmation ≤ 250 ms (synchronous REST), kitchen sees ticket ≤ 500 ms (async path). The relay poll interval (200 ms) is the dominant async cost — under load it switches to `LISTEN/NOTIFY` trigger for <50 ms publish.

## 4. Observability

- **Traces**: OpenTelemetry spans stitched across `PWA → nginx → api → outbox → worker → socket` (traceparent propagated through event payloads).
- **Metrics**: Prometheus — per-endpoint latency, socket fan-out lag, outbox pending gauge (alert if > 100), queue depth, STT confidence histogram, voice funnel counters (MGT-18).
- **Logs**: structured JSON (pino), request id + trace id on every line, shipped to Loki; PII-scrubbed.
- **Synthetics**: staging suite opens a QR session, places an order, asserts KDS ticket + guest status update < 500 ms, every 5 min; on-prem branch agents run the same probe locally.
- **Voice quality**: weekly report on `stt_confidence_avg`, top failed intents, drop-off turn index — feeds prompt/tool iteration.

## 5. Growth boundaries (when to revisit architecture)

| Trigger | Threshold | Action |
|---|---|---|
| api pods > 12 or deploy contention | sustained | Extract `reports` module to own service (ADR-001 exit path) |
| Postgres primary CPU > 70% sustained | — | Move `order_events`/`audit_logs` to TimescaleDB or cold-store to S3 (Parquet) |
| Org > 500 branches | — | Cell-based sharding: one PG+Redis cell per region, org→cell routing at nginx |
| Voice adoption > 30% sessions | — | Dedicated inference pool / self-hosted STT for cost control (ADR-005) |
