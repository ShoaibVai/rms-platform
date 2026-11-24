# ADR-012 — One deterministic agent brain in `packages/ai` (Vercel AI SDK 7)

**Status**: Accepted · **Date**: 2026-11-24
**Amends**: ADR-005 (LLM seam only; STT/TTS adapters unchanged)

## Context

The voice gateway and the text fallback must share one agent brain. Today the
tool catalog is static JSON and exists only in `voice-gateway`; the API has no
text-chat path. Vercel AI SDK 7 provides streaming, tool calling and loop
control, but it must not give the DB-free gateway database access.

## Decision

Create `packages/ai` with `ai@7`, `@ai-sdk/openai-compatible@3`, Zod and
`@rms/shared-types` only:

- It exports `buildToolSet(snapshot, port)` and `runAgentTurn(...)`.
- Tools are built **per turn** from the active branch menu, so 86'd items are
  absent from the Zod enum at runtime (`CUS-02`).
- Modifier/allergen validation is enforced in the Zod schema and again in the
  server port (`CUS-08`, `CUS-12`).
- `submitOrderToKitchen` accepts no items or prices; the server cart is the
  source of truth and totals are computed in a Drizzle transaction.
- `voice-gateway` implements an HTTP `AgentToolPort` over `/i` and remains
  DB-free. `services/api` implements an in-process port for `UI-16` text turns
  and `CUS-14` quick replies.
- STT/TTS adapters stay in `voice-gateway`; `experimental_streamSpeech` is not
  used, preserving ADR-005's provider abstraction.

AI SDK 7 naming is binding: `instructions` (not `system`), `stopWhen:
isStepCount(4)` (not `maxSteps`), `result.stream` (not `fullStream`),
`tool({ inputSchema })`, `tool-result.output`, `onStepEnd`.

## Consequences

**Positive**: one deterministic brain, identical tool schemas in both paths,
dynamic availability, and a gateway that still cannot touch the database.

**Negative**: a new package and a port interface; tool schemas can be large for
very large menus (cap and fall back to server-validated UUIDs); AI SDK 7 is
ESM-only and requires Node ≥22 and Zod ≥3.25.76.

**Rejected**: putting AI SDK in `voice-gateway` only (text fallback would
duplicate tools); putting DB access in the gateway (violates ADR-005); static
tool enums (86'd items remain orderable by the model).
