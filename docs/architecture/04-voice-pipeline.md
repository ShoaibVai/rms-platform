# 04 — Voice Pipeline Sub-Architecture (TEC-07)

Voice-first virtual waiter (CUS-11…14), modeled on the reference site's pattern: named persona, natural-language ordering, two-way visual sync, human escape hatch. Full design for Phase 2, with Phase-1-safe integration points.

## 1. Pipeline overview

```mermaid
flowchart LR
    MIC["Guest PWA\nAudioWorklet\n16 kHz PCM16\n+ echo cancel / VAD"]
    VG["voice-gateway (Node.js)\nper-session FSM · barge-in · turn router"]
    STT["STT adapter\nDeepgram streaming\n(interim + final)"]
    AGENT["Agent orchestrator\nLLM tool-calling\n+ menu context injection"]
    TTS["TTS adapter\nstreaming audio back"]
    API["api (internal, service token)\ntool execution → domain events"]
    UI["Guest PWA\ntranscript + live menu\nhighlight + live cart"]

    MIC <==|"WSS binary frames"| VG
    VG <==>|"/stream text"| STT
    VG -->|"prompt + tools"| AGENT
    AGENT <==|"tool calls / results"| API
    VG <==|"sentence chunks"| TTS
    VG ==>|"WS: transcript, cart deltas,\nagent state"| UI
    API -->|"events"| BUS[("Redis Streams → Socket.IO")]
    BUS --> UI
```

One bidirectional WebSocket per session carries: client→server binary PCM frames; server→client JSON frames (`transcript.partial`, `transcript.final`, `agent.state`, `cart.delta`, `tts.audio` base64 or a separate binary channel).

## 2. Conversation state machine (per session, in Redis, TTL 30 min)

```mermaid
stateDiagram-v2
    [*] --> IDLE: session opened, persona greeting plays
    IDLE --> LISTENING: guest taps mic / barge-in detected
    LISTENING --> TRANSCRIBING: VAD end-of-speech
    TRANSCRIBING --> THINKING: final transcript
    THINKING --> TOOLCALL: LLM requests tool(s)
    TOOLCALL --> THINKING: tool results appended
    THINKING --> SPEAKING: assistant text ready
    SPEAKING --> LISTENING: TTS done OR barge-in
    TOOLCALL --> ERROR: tool/availability failure
    SPEAKING --> ERROR: TTS failure
    ERROR --> LISTENING: "Sorry, say that again" / text fallback offer
    LISTENING --> IDLE: 20 s silence
    IDLE --> HANDOFF: human-help tool or 3 consecutive errors
    HANDOFF --> [*]: staff notified with table number
```

Rules:
- **Barge-in**: while SPEAKING, any VAD voice energy cancels TTS playback immediately (frontend stops audio + gateway drops pending TTS chunks).
- **Error budget**: 3 consecutive STT/LLM failures → proactively surface the "Ask for a human" action (CUS-09) and pin the text input (UI-16).
- **Language**: locale selected at session open (UI-07); STT and TTS language switch mid-session re-opens the session with the same cart.

## 3. Agent design (LLM tool-calling)

### 3.1 Menu context injection (OrderWorder pattern, S6)

The effective branch menu (org catalog ⨝ branch overrides, only in-stock items) is compiled into a **compact, token-budgeted JSON** (~2–4k tokens for 150 items: id, name, price, dietary tags, allergens, top-3 modifiers, sold-out flag) and injected into the system prompt per session, refreshed on `item.sold_out` events. This keeps allergen answers (CUS-08) accurate without per-question tool round-trips; availability is still verified server-side on add.

### 3.2 Tool catalog (tools are thin wrappers over the same REST contracts staff use)

| Tool | Maps to | Effect |
|---|---|---|
| `browseOrHighlightMenu(query?, filters?)` | `GET /internal/menu/search` | Returns ranked items + `highlight_ids` → drives UI-09 highlight |
| `upsertCartItem(itemId, qty, modifiers?, notes?)` | `POST /internal/cart/items` | Updates the server cart; UI-10 updates |
| `removeCartItem(lineId)` | `DELETE /internal/cart/items/:lineId` | |
| `setDietaryAllergies(allergens[])` | `POST /internal/cart/filters` | Stamped on order → kitchen callout (UI-23) |
| `getCart()` | `GET /internal/cart` | Ground truth for "what did I order?" |
| `checkAvailability(itemId)` | `GET /internal/menu/items/:id` | Handles mid-order sellouts (UI-18) |
| `suggestItems(kind: popular)` | `GET /internal/menu/suggestions` | Quick-reply chips (UI-11) |
| `escalateToHuman(reason)` | `POST /internal/human-help` | Notifies floor staff (CUS-09) |
| `submitOrderToKitchen()` | `POST /internal/cart/checkout` | Server recomputes totals and hands to KDS/payment (SCR-06) |

Cart lives server-side as the durable Postgres draft `cart_drafts` / `cart_items`
(ADR-013), persisted to `orders` on checkout — never in the LLM's memory. The model reads
state via `get_cart`, which eliminates drift between what the guest heard and what the
kitchen will cook. Every cart mutation, spoken or tapped, bumps `cart_drafts.version` and
writes `cart.updated`, so the guest PWA and the agent see one cart.

### 3.3 Guardrails

- All item/modifier IDs are resolved server-side; the LLM cannot invent items (fuzzy name match happens in `search_menu`, the add tool validates IDs).
- Price totals are always computed server-side; the agent never states a total that isn't from a tool result.
- Prompt-injection hardening: menu content is data-escaped into the prompt; guest utterances are never concatenated into tool call arguments.
- Every turn is capped: max 4 tool calls per turn, 12 s LLM timeout → error path.

## 4. Latency budget (NFR: voice response < 1.5 s after end of speech)

| Stage | Budget | Technique |
|---|---|---|
| VAD end-of-speech → final transcript | 300 ms | Streaming STT; final is usually the last interim + punctuation |
| LLM first token | 500 ms | Small-fast model for routing/intent, larger model only for chatty turns; prompt cache for menu context |
| First tool round-trip | 200 ms | Internal REST on same host/loopback or service mesh |
| TTS first audio out | 300 ms | Streaming TTS (sentence-chunked), play while LLM still streams |
| **Total (perceived)** | **≤ 1.3 s** | Speech starts after the first sentence, not after full generation |

## 5. Provider abstraction (ADR-005)

`STTAdapter` / `TTSAdapter` interfaces; ship adapters for Deepgram (STT), ElevenLabs (TTS), OpenAI-compatible (LLM). Self-host fallbacks: faster-whisper (STT), Piper (TTS), local vLLM model — for the on-prem, data-ownership deployment (TEC-02) where no audio may leave the building. The LLM is now a Vercel AI SDK model created in `@rms/ai` from the same `branches.voice_config` provider id; the gateway still has no DB access (ADR-012). `voice_config` also holds persona name/avatar (UI-01) and greeting script.

## 6. Session capture & analytics (MGT-18, UI-36)

Every session writes:
- `voice_sessions` (outcome: `converted | abandoned | handoff | error`, avg STT confidence, turn count, durations)
- `voice_turns` (role, text, intent/tool calls JSONB, per-stage latency ms, STT confidence)
- Funnel events: `session.started → cart.first_item → checkout.intended → order.placed → payment.captured`, each with timestamps → powers the Sessions → Carts → Orders → Handoffs funnel chart (UI-36) and drop-off analysis.

**Privacy (spec §5):** raw audio is never persisted. Transcripts are retained per branch policy (default 30 days) with explicit-consent flag; guest data export/deletion cascades to voice sessions.

## 7. Phase 3 wire protocol (implemented)

The gateway is a raw WebSocket at `/voice/stream?token=<guest session token>&locale=en`.
Binary messages are PCM16 16 kHz mono; JSON frames are validated by
`packages/shared-types/src/voice.ts` on both ends.

| Direction | Frame | Purpose |
|---|---|---|
| client → gateway | `audio.start` | Open the STT stream (implicit on first binary chunk). |
| | `audio.end` / `turn.end` | End of speech / push-to-talk release; finalize the transcript. |
| | `barge_in` | Cancel TTS playback and return to `listening`. |
| | `text.input` | Text fallback (UI-16); bypasses STT. |
| | `filters.set` | Allergy/dietary chips (UI-13) write to the server-side cart. |
| | `checkout` | Deterministic checkout button (no LLM turn). |
| | `session.close` | Finalize the session and release the active-stream lock. |
| gateway → client | `session.ready` | Session id, branch/table, locale, persona, greeting, menu version. |
| | `agent.state` | FSM state (`idle → listening → … → speaking`). |
| | `transcript.partial` / `transcript.final` | STT output with confidence. |
| | `cart.delta` | Server-side cart snapshot after every tool mutation. |
| | `order.created` | Voice checkout succeeded: order id, number and total (client navigates to status/payment). |
| | `menu.item_sold_out` | Live 86 pushed from the `rms:events` consumer group. |
| | `menu.highlight` | UI-09: scroll/highlight the items the agent is discussing. |
| | `tts.audio` | Base64 PCM chunk; `final: true` closes the utterance. |
| | `handoff` / `error` | Human handoff or a retryable turn/STT error. |

One active stream per guest session is enforced with a Redis `SET NX` lock
(`VOICE_MAX_ACTIVE_SECONDS`, default 30 min). The FSM lives in
`rms:voice:fsm:{sessionId}`; the cart is the durable Postgres draft (ADR-013), never in
the LLM. `voice_sessions`, `voice_turns` and the funnel events are written by the api
through `/i/voice/*`, so the gateway remains DB-free by construction.

The guest PWA's text fallback uses the guest surface: `POST /g/agent/turns` appends to the
guest's active `voice_sessions` row (409 `voice-session-required` when the WS session is
not open) and `GET /g/agent/quick-replies` serves the UI-11 chips from
`MenuService.getSuggestions`.
