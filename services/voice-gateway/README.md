# voice-gateway — voice pipeline service (TEC-07, ADR-005)

Phase 3 implementation of `docs/architecture/04-voice-pipeline.md`:

```
services/voice-gateway/src/
├── ws/              # /voice/stream WebSocket: PCM16 in, JSON + TTS frames out
├── fsm/             # conversation FSM (Redis, TTL 30 min), barge-in, failure budget
├── adapters/
│   ├── stt/         # deepgram (streaming, bn+en) | whisper-local (HTTP) | fake
│   ├── llm/         # openai-compatible tool calling | fake
│   └── tts/         # elevenlabs (streaming) | piper-local (HTTP) | fake
├── agent/           # menu-context prompt, 10-tool router, orchestrator guardrails
├── internal/        # `/i` client (service token) — the only outbound boundary
├── analytics/       # voice_sessions / voice_turns / funnel via `/i/voice/*`
└── menu/            # `item.sold_out` / `item.restored` stream consumer group
```

- **No database access.** There is no `@rms/db` / `@prisma/client` dependency or import;
  `src/no-db-access.spec.ts` fails CI if one is added. All session and transcript writes
  go through `api /i/voice/*` (docs/contracts/01-rest-api.md §4).
- **Provider choice per branch** via `branches.voice_config.providers`, defaulting to the
  process environment. The call sites only know `STTAdapter` / `LLMAdapter` / `TTSAdapter`.
- **Guardrails**: ≤ 4 tool calls per turn, 12 s turn timeout, server-side ID/price
  resolution, three consecutive failures → `request_human` + handoff frame.
- **Privacy**: raw audio is never persisted; transcripts follow the branch retention
  policy (default 30 days) and are pruned by the worker.
- **Live 86**: an independent `rms:events` consumer group refreshes the session context
  and pushes `menu.item_sold_out` (UI-18).

## Wire protocol

Client → gateway: binary PCM16 16 kHz frames, or JSON
`audio.start | audio.end | turn.end | barge_in | text.input | session.close`.
Gateway → client: `session.ready | agent.state | transcript.partial | transcript.final |
cart.delta | menu.item_sold_out | tts.audio | handoff | error`.
The zod definitions are in `packages/shared-types/src/voice.ts`; both ends share them.

## Run

```bash
pnpm --filter @rms/voice-gateway build
node services/voice-gateway/dist/main.js

# probes
curl -fsS http://localhost:3102/health
curl -fsS http://localhost:3102/metrics
```

For local development or CI, set `STT_PROVIDER=fake`, `LLM_PROVIDER=fake`,
`TTS_PROVIDER=fake`; the recorded adapter contract tests use fixtures and local servers,
never a paid provider. `pnpm build && pnpm test:integration` exercises a live WS session.
