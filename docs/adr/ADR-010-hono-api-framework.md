# ADR-010 — Hono is the API framework (modular monolith unchanged)

**Status**: Accepted · **Date**: 2026-11-24
**Amends**: ADR-001 (framework choice only)

## Context

ADR-001 chose NestJS for the modular monolith. The platform now standardizes on
Hono for its smaller runtime, explicit middleware composition, Web-standard
request/response model and end-to-end RPC types (`AppType` + `hc`). The domain
boundaries, process topology and transaction rules in ADR-001 remain valid.

## Decision

Replace NestJS with **Hono 4** in `services/api`:

- One deployable API, one bounded context per directory under `services/api/src/`.
- Module communication stays limited to exported service facades and the outbox.
- The request path is `router → middleware (auth/RBAC/idempotency/validator) → facade → Drizzle tx`.
- Socket.IO remains attached to the same `http.Server` created by
  `@hono/node-server`'s `createAdaptorServer` (ADR-002 unchanged).
- Export `AppType` for typed clients; the runtime client wrapper stays in
  `packages/ui-kit` plus the offline `ApiClient`/`Outbox`.

No microservice split, no second realtime transport, and no cross-module table
writes. The migration is framework-level, not architecture-level.

## Consequences

**Positive**: fewer runtime dependencies, explicit composition, Web-standard
handlers, RPC types without code generation, and a smaller container image.

**Negative**: Nest decorators/pipes/guards must be ported to middleware and a
route manifest; DI becomes a composition root; `hc` requires chained routes and
literal status codes. A Hono+Socket.IO spike is mandatory before the API stage.

**Rejected**: keeping NestJS and adding Hono for new modules (two frameworks,
two auth stacks); Express-only (no typed RPC); Fastify (same porting cost without
the RPC story).
