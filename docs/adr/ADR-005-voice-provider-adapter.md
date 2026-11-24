# ADR-005 — Voice pipeline: managed AI providers behind adapters, streaming end-to-end

**Status**: Accepted · **Date**: 2026-11-22

## Context
TEC-07 (Phase 2) needs STT → tool-calling LLM → TTS under a 1.5 s perceived-latency budget, in Bengali + English (spec open question #3), with a self-hostable deployment option where audio must not leave the premises (TEC-02), and per-branch persona/config (spec assumption #1).

## Decision
A dedicated **voice-gateway** process owning one WebSocket per session (PCM 16 kHz up, JSON + audio frames down), with three narrow adapter interfaces:

- `STTAdapter` — default **Deepgram streaming** (Bengali + English, interim results needed for barge-in and <300 ms finals). Self-host fallback: faster-whisper.
- `LLMAdapter` — **OpenAI-compatible** endpoint (tool calling); the interface, not the vendor, is the contract, so vLLM/self-hosted models work for on-prem. **Amended by ADR-012:** the LLM is now a Vercel AI SDK model created in `@rms/ai`; the gateway still has no DB access.
- `TTSAdapter` — streaming, sentence-chunked; default ElevenLabs (bn+en voices), fallback Piper (local).

Provider selection is **per-branch config** (`branches.voice_config`), including persona name/avatar and greeting script. The agent itself is stateless across turns except for the Redis-backed session FSM and a **server-side cart** — the LLM never holds order state, it calls tools (see voice doc §3). Menu context is injected into the system prompt (OrderWorder pattern) and refreshed on `item.sold_out`.

## Consequences
**Positive**: vendor swappable per branch without code change; on-prem "no audio egress" mode is a config flip; latency budget achievable with streaming at all three stages.
**Negative**: three providers to integration-test (contract tests recorded per adapter); cost per session must be monitored (funnel + cost dashboard, NFR doc); barge-in echo cancellation depends on browser AEC quality (fallback: push-to-talk mode).
**Rejected**: browser-only Web Speech API (no Bengali consistency, no server-side audit of transcripts); single-vendor lock (e.g., one "voice agent" SaaS) — conflicts with data-ownership requirement and per-branch config.

## Phase 3 implementation note

- The gateway is a raw `ws` server on `/voice/stream` (port 3100), not Socket.IO. It has
  no database dependency; `services/voice-gateway/src/no-db-access.spec.ts` fails CI if
  Prisma or `DATABASE_URL` appears.
- Session capture uses the internal surface: `POST /i/voice/sessions`, `GET .../menu-context`,
  `POST .../turns`, `POST .../events`, `POST .../end` (docs/contracts/01-rest-api.md §4).
  The api owns `voice_sessions`/`voice_turns` and writes the funnel outbox events.
- Adapters shipped: `deepgram` / `whisper-local`, `openai` (compatible function calling),
  `elevenlabs` / `piper-local`, plus `fake` for CI. Recorded fixtures with local fake
  servers are the contract tests; paid providers are never called from a test.
- Guardrails are enforced in the orchestrator: ≤4 tool calls/turn, 12 s turn timeout,
  server-side ID/price resolution, three consecutive failures → human handoff.
- Live 86: an independent `rms:events` consumer group pushes `menu.item_sold_out` into
  active sessions; the LLM's menu context is refreshed without a DB read.
