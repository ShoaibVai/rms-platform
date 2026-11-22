# 05 — Deployment Topology (TEC-02: self-hostable + cloud)

## 1. Two supported topologies, same images

| | **On-prem single-branch** | **Cloud multi-branch** |
|---|---|---|
| Target | One restaurant, local LAN, survives WAN outage | Org with 10–200 branches |
| Compute | 1× mini-PC (8 GB): full `docker compose` stack | Kubernetes or ECS; api 2+ replicas, worker 2+, voice-gateway autoscaled |
| DB | Postgres container + nightly local backup + WAL to NAS | Managed Postgres (primary + read replica) + PITR |
| DNS | `branch.local` on LAN; QR codes resolve locally, fall back to public domain | `api.rms.example.com`, per-branch codes `/{branchCode}/{tableCode}` |
| AI providers | Optional local STT/TTS (no audio egress) | Managed providers |
| Printers | LAN/BT thermal printers, direct from worker | Site-local print agent or cloud-print relay |

## 2. On-prem topology (docker-compose in repo root)

```mermaid
flowchart TB
    WIFI["Restaurant WiFi\n(guests + staff tablets)"]
    FW["Edge router / TLS (LE DNS-01)\nWAN failover → LAN-only mode"]
    NG["nginx\nserves PWAs · proxies api + voice WS"]
    subgraph host["Docker host (mini-PC)"]
        APIx["api (x1)"]
        WRKx["worker (x1)\n+ print agent"]
        VGx["voice-gateway (x1)"]
        PGx[("postgres + nightly pg_dump\n+ WAL archive")]
        RDx[("redis (AOF)")]
        MOx[("minio")]
        PROM["prometheus + grafana\n(local dashboards)"]
    end
    PRN["Thermal printers (LAN)"]
    NET["Internet (optional)"]

    WIFI --> FW --> NG --> APIx
    NG --> VGx
    APIx & WRKx & VGx --> PGx
    APIx & WRKx & VGx --> RDx
    WRKx --> PRN
    APIx & VGx <-->|"gateways, AI providers\n(best effort; offline mode without)"| NET
    WRKx --> MOx
    APIx --> PROM
```

WAN outage behavior: PWAs switch to cached mode, ordering/KDS/bumping continue on LAN, cloud-payment fallback = cash + pay-on-reconnect link (MGT-15 SMS), outbox drains when WAN returns.

## 3. Cloud topology

```mermaid
flowchart TB
    CDN["CDN (static PWA assets)"]
    LB["L7 load balancer (WSS sticky for /voice/*)"]
    subgraph k8s["Kubernetes / ECS"]
        API1["api xN (HPA on CPU + WS conn count)"]
        VG1["voice-gateway xN (HPA on active sessions)"]
        WRK1["worker xN (queue-depth HPA)"]
    end
    subgraph data["Managed data"]
        PGP[("Postgres primary\n+ read replica (reports)")]
        RDC[("Redis cluster\n(queues + adapter + streams)")]
        S3[("S3 object storage")]
    end
    OBS["Observability: OTel → Prometheus/Grafana;\nlogs → Loki; traces → Tempo"]

    CDN & LB --> API1
    LB -->|"sticky WSS"| VG1
    API1 & VG1 & WRK1 --> PGP
    API1 & VG1 & WRK1 --> RDC
    WRK1 --> S3
    API1 & VG1 --> OBS
```

Scaling notes: Socket.IO Redis adapter lets any api replica emit to any socket; voice-gateway sessions are sticky per WS but stateless across sessions (Redis-backed FSM), so pods are disposable.

## 4. Environments & CI/CD

- `dev` (compose) → `staging` (cloud, synthetic branch + seeded data + Playwright smoke suite) → `prod` (tagged releases).
- Migrations: Prisma migrate, expand-contract pattern (add column → dual-write → backfill → drop), never destructive in a release.
- Config: 12-factor env vars (`.env.example` in repo root); per-branch settings live in DB, not env.

## 5. Backup / DR

| Asset | RPO | Method |
|---|---|---|
| Postgres | ≤ 5 min | WAL archiving + managed PITR (cloud); NAS WAL + nightly dump (on-prem) |
| Object storage | 24 h | Bucket replication / restic to NAS |
| Redis | 0 (ephemeral by design) | Queues drain to Postgres outbox; losing Redis loses nothing durable |
| Branch print/edge config | 24 h | Exported JSON in object storage |
