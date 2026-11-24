# @rms/ai — shared deterministic restaurant agent

One agent brain for both surfaces (ADR-012):

- `services/voice-gateway` implements `AgentToolPort` over `/i` and streams
  `result.stream` text into TTS.
- `services/api` will implement the same port in-process for the text fallback
  (`UI-16`) and quick replies (`CUS-14`).

**Hard boundary:** this package imports only `ai`, `@ai-sdk/openai-compatible`,
`zod` and `@rms/shared-types`. It must never import `@rms/db`, Drizzle, `pg` or
read `DATABASE_URL`; `src/no-db-access.spec.ts` enforces that.

Key exports:

| Export                         | Purpose                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `buildToolSet(snapshot, port)` | Dynamic tools; 86'd items absent from the enum, modifiers validated per item.              |
| `startAgentTurn(...)`          | AI SDK 7 `streamText` with `stopWhen: isStepCount(4)`, 12s timeout, serialized tool calls. |
| `buildInstructions(snapshot)`  | Persona/locale prompt with menu data delimited as untrusted data.                          |
| `SentenceChunker`              | First-sentence TTS chunking for the ≤1.3s perceived latency budget.                        |
| `createBranchModel(...)`       | OpenAI-compatible model factory, or the deterministic fake model for CI.                   |

AI SDK 7 API names are binding: `instructions` (not `system`), `result.stream`
(not `fullStream`), `inputSchema` (not `parameters`), `tool-result.output`,
`onStepEnd`, `isStepCount`.
