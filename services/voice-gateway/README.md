# voice-gateway — voice pipeline service (TEC-07, ADR-005/ADR-012)

Phase 2/3 implementation of `docs/architecture/04-voice-pipeline.md`:

```
services/voice-gateway/src/
├── ws/              # /voice/stream WebSocket: PCM16 in, JSON + TTS frames out
├── fsm/             # conversation FSM (Redis, TTL 30 min), barge-in, failure budget
├── adapters/
│   ├── stt/         # deepgram (streaming, bn+en) | whisper-local (HTTP) | fake
│   └── tts/         # elevenlabs (streaming) | piper-local (HTTP) | fake
├── agent/           # AI SDK orchestrator + HTTP tool port
├── internal/        # `/i` client (service token) — the only outbound boundary
├── analytics/       # voice_sessions / voice_turns / funnel via `/i/voice/*`
└── menu/            # `item.sold_out` / `item.restored` stream consumer group
```

- **No database access.** There is no `@rms/db`, `drizzle-orm`, `pg` or
  `@prisma/client` dependency/import; `src/no-db-access.spec.ts` fails CI if one
  is added. All writes go through `api /i/*` (docs/contracts/01-rest-api.md §4).
- **One agent brain.** `@rms/ai` owns the Vercel AI SDK model + tool loop; the
  gateway implements its `AgentToolPort` over `/i`. Adaptive provider choice is
  still per branch via `branches.voice_config.providers`.
- **Dynamic tools.** The tool set is rebuilt every turn from the effective branch
  menu, so 86'd items disappear from the `upsertCartItem` enum. Modifiers are
  validated against the item before execution.
- **Guardrails**: ≤ 4 tool steps, 12 s turn timeout, server-side ID/price
  resolution, three consecutive failures → human handoff.
- **Privacy**: raw audio is never persisted; transcripts follow the branch
  retention policy (default 30 days) and are pruned by the worker.
- **Live 86**: an independent `rms:events` consumer group refreshes the session
  snapshot and pushes `menu.item_sold_out` (UI-18).

## Wire protocol

Client → gateway: binary PCM16 16 kHz frames, or JSON
`audio.start | audio.end | turn.end | barge_in | text.input | filters.set | checkout | session.close`.
Gateway → client: `session.ready | agent.state | transcript.partial | transcript.final |
cart.delta | order.created | menu.item_sold_out | menu.highlight | tts.audio | handoff | error`.
The zod definitions are in `packages/shared-types/src/voice.ts`; both ends share them.

## Run

```bash
pnpm --filter @rms/ai build
pnpm --filter @rms/voice-gateway build
node services/voice-gateway/dist/main.js

# probes
curl -fsS http://localhost:3102/health
curl -fsS http://localhost:3102/metrics
```

For local development or CI, set `STT_PROVIDER=fake`, `LLM_PROVIDER=fake`,
`TTS_PROVIDER=fake`; the recorded adapter contract tests use fixtures and local servers,
never a paid provider. `pnpm build && pnpm test:integration` exercises a live WS session.
