# Voice provider failover

The voice gateway (ADR-005/012) uses two narrow adapters plus a DB-free AI SDK
agent. Providers are selected by env; the API never branches on a vendor.

| Stage | Env | Values |
|---|---|---|
| STT | `STT_PROVIDER` | `deepgram`, `whisper-local`, `fake` |
| LLM | `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | `openai`, `fake` |
| TTS | `TTS_PROVIDER`, `ELEVENLABS_*` | `elevenlabs`, `piper-local`, `fake` |

## Detect

```bash
curl -fsS http://localhost:3102/health           # voice-gateway
curl -fsS http://localhost:3102/metrics | grep -E \
 'rms_voice_turns_total|rms_voice_failures_total|rms_voice_turn_latency_seconds'
```

Alerts/symptoms:

- `rms_voice_failures_total` climbing, `rms_voice_turns_total{outcome="error"}`.
- `rms_voice_turn_latency_seconds` p99 > 1.5 s (5 m).
- Guests report no audio; KDS/staff still receive orders (voice is isolated).
- The gateway hands off to a human after three consecutive turn failures
  (`voice.handoff` event); check `handoff_reason` in the admin funnel.

## Switch provider

1. Update the secret/env (`.env` locally, secret manager in cloud) — never log
   keys.
2. Restart only the voice gateway:
   ```bash
   docker compose --profile voice up -d voice-gateway
   curl -fsS http://localhost:3102/health
   ```
3. Open a test session and check the bootstrap `providers` block plus
   `rms_voice_turns_total{outcome="ok"}`.
4. Verify the API side: `POST /i/voice/sessions` still returns the persona,
   menu version and retention policy (it is provider-agnostic).

## Degrade to text/QR

If no provider is healthy, voice is optional:

```bash
docker compose stop voice-gateway
```

`/voice/` then returns 502 at nginx; guests continue with `/g/*` QR ordering and
`POST /g/human-help` for staff assistance. No order data lives in the gateway,
so stopping it cannot corrupt carts or orders.

## Guardrails (do not tune casually)

- `stopWhen: isStepCount(4)`, 12 s per-turn timeout, server-side ID/price
  resolution, cart is server-side (ADR-013).
- Raw audio is never persisted; transcripts follow the branch retention policy
  (default 30 days, hard-deleted by the worker).
- After an incident, replay the affected `voice.handoff` DLQ entries
  (`dlq-replay.md`) and confirm the funnel in `/a/branches/:id/reports/voice-funnel`.
