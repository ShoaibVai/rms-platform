# ADR-001 — Modular monolith first (with extraction paths)

**Status**: Accepted · **Date**: 2026-11-22

## Context
Target state spans guest ordering, KDS, inventory, CRM, loyalty, payroll-adjacent features, voice AI, and multi-branch reporting — easily mistaken for a microservices greenfield. Team size is small; the P0→P2 phasing means domain understanding will evolve for ~a year. Spec NFRs demand <500 ms end-to-end kitchen latency and a self-hostable single-box deployment (TEC-02).

## Decision
A single **NestJS modular monolith (`api`)** with 16 bounded-context modules (see component doc §1), plus exactly two satellite processes carved out from day one — `worker` (blocking I/O: printers, messaging, report builds) and `voice-gateway` (long-lived audio streams, bursty AI latency) — because their scaling and failure profiles differ, not for organizational reasons.

Rules that keep extraction cheap:
- Modules communicate only through exported application services and the outbox; **no cross-module table writes**, no shared repositories.
- Every module's data is identifiable by aggregate (`orders`, `menu_items`, …) so a future service boundary equals a module boundary.
- Contracts (REST/WS/events) are versioned from day one (event `_v2` suffix rule).

## Consequences
**Positive**: one deploy, one migration chain, one trace — trivially satisfies the on-prem single-box mode; refactoring across modules is a compile step, not a distributed-systems project; startup latency and ops load fit a small team.
**Negative**: discipline required (CI architecture lint: module-import graph must stay acyclic, no `Schema` imports across module boundaries); a memory leak in any module affects the whole api (mitigated by pod-level restarts and the fact that heavy work lives in `worker`).
**Extraction triggers** (from NFR doc §5): api pods > 12, reports queries degrading OLTP, or an org needing regional isolation → first extraction candidates: `reports` (read replica already isolates load), then `voice` if session volume demands.
**Rejected**: microservices from day one (distributed transactions for order+inventory+events, 16× CI/CD surface, self-hosting becomes unrealistic); serverless functions (stateful socket fan-out and printer connections are a poor fit).
