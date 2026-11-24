import { isStepCount, streamText } from 'ai';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import { buildInstructions } from './prompt.js';
import { buildToolSet } from './tools.js';
import type { AgentMenuSnapshot, AgentToolPort } from './types.js';

export interface AgentTurnInput {
  model: LanguageModel;
  snapshot: AgentMenuSnapshot;
  messages: ModelMessage[];
  port: AgentToolPort;
  abortSignal?: AbortSignal;
  onStepEnd?: Parameters<typeof streamText>[0]['onStepEnd'];
  onError?: Parameters<typeof streamText>[0]['onError'];
}

/**
 * One deterministic turn. The caller consumes `result.stream` (AI SDK 7 name)
 * and pipes text deltas into sentence-chunked TTS. `stopWhen: isStepCount(4)`
 * is the hard tool-loop cap; the 12s timeout is the wall-clock cap.
 */
export function startAgentTurn(input: AgentTurnInput) {
  const tools: ToolSet = buildToolSet(input.snapshot, input.port);
  const result = streamText({
    model: input.model,
    instructions: buildInstructions(input.snapshot),
    messages: input.messages,
    tools,
    stopWhen: isStepCount(4),
    toolChoice: 'auto',
    temperature: 0,
    seed: 42,
    toolCallConcurrency: 1,
    timeout: { totalMs: 12_000, firstChunkMs: 1_200, toolMs: 2_500 },
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    ...(input.onStepEnd ? { onStepEnd: input.onStepEnd } : {}),
    ...(input.onError ? { onError: input.onError } : {}),
  });
  return { result, tools };
}
