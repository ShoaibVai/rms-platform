# ADR-015 — RPC types via `AppType`/`hc`, with the offline client retained

**Status**: Accepted · **Date**: 2026-11-24
**Amends**: ADR-002 client-wrapper note

## Context

Hono can export the server route type and generate a typed client (`hc`).
The PWAs also need offline replay, `Idempotency-Key` injection, RFC 9457 problem
parsing and IndexedDB queueing, which `hc` does not provide by itself.

## Decision

1. `services/api/src/app.ts` exports `AppType` (chained routers, literal status
   codes, `zValidator` on the same chain).
2. `packages/ui-kit/src/rpc.ts` exports a compiled `createRmsClient` using
   `hc<AppType>` and `ApplyGlobalResponse` for problem+json.
3. The existing `ApiClient` + `Outbox` remain the **mutation transport** for
   guest/staff/KDS offline flows. Their method types are derived with
   `InferRequestType` / `InferResponseType` from the RPC client.
4. Socket.IO remains the only realtime transport; the client wrapper stays in
   `ui-kit` (ADR-002).

## Consequences

**Positive**: end-to-end request/response types without codegen, while offline
replay and identical-response idempotency keep working.

**Negative**: `hc` requires literal status codes and chained handlers; global
error types need `ApplyGlobalResponse`; large route unions can slow the IDE, so
the client type is precomputed in `ui-kit`.

**Rejected**: replacing the offline client with `hc` (loses outbox/idempotency);
hand-written DTOs only (drift); GraphQL/tRPC (new transport, rejected by ADR-001).
