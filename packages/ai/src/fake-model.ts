import { randomUUID } from 'node:crypto';
import { MockLanguageModelV4 } from 'ai/test';
import type { LanguageModel } from 'ai';
import type { AgentMenuItem } from './types.js';

interface StreamPart {
  type: string;
  [key: string]: unknown;
}

function usage() {
  return {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 10, text: 10, reasoning: 0 },
  };
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === 'object' && part !== null && 'text' in part
          ? String((part as { text?: unknown }).text ?? '')
          : '',
      )
      .join(' ');
  }
  return '';
}

function userText(prompt: unknown): string {
  if (!Array.isArray(prompt)) return '';
  return prompt
    .filter(
      (message): message is { role?: unknown; content?: unknown } =>
        typeof message === 'object' && message !== null,
    )
    .filter((message) => message.role === 'user')
    .map((message) => contentText(message.content))
    .join(' ')
    .trim();
}

function streamOf(parts: StreamPart[]): ReadableStream<StreamPart> {
  return new ReadableStream<StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

function textStream(text: string): StreamPart[] {
  const id = 'text-1';
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id },
    { type: 'text-delta', id, delta: text },
    { type: 'text-end', id },
    { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: usage() },
  ];
}

function toolStream(name: string, input: unknown): StreamPart[] {
  return [
    { type: 'stream-start', warnings: [] },
    {
      type: 'tool-call',
      toolCallId: randomUUID(),
      toolName: name,
      input: JSON.stringify(input),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: usage() },
  ];
}

/**
 * Deterministic local/CI model. It exercises the same AI SDK tool loop as a
 * provider without network access. This is not a production provider.
 */
export function createFakeRestaurantModel(
  menuItems: AgentMenuItem[],
  options: { locale?: 'en' | 'bn' } = {},
): LanguageModel {
  return new MockLanguageModelV4({
    provider: 'rms-fake',
    modelId: 'fake-restaurant',
    doStream: async (call) => {
      const prompt = JSON.stringify(call.prompt ?? []);
      const text = userText(call.prompt);
      const normalized = (text || prompt).toLowerCase();

      if (Array.isArray(call.prompt) && call.prompt.some((message) => message.role === 'tool')) {
        const reply =
          options.locale === 'bn' ? 'ঠিক আছে, আপডেট করা হয়েছে।' : 'Done — your cart is updated.';
        return { stream: streamOf(textStream(reply)) as never };
      }
      if (/human|help|staff|वेटर|মানুষ/.test(normalized)) {
        return {
          stream: streamOf(
            toolStream('escalateToHuman', {
              reason: 'human_request',
              detail: 'Guest asked for a human',
            }),
          ) as never,
        };
      }
      if (/checkout|check out|pay|bill|পেমেন্ট/.test(normalized)) {
        return {
          stream: streamOf(toolStream('submitOrderToKitchen', { confirm: true })) as never,
        };
      }
      if (/cart|what did i|আমার অর্ডার/.test(normalized)) {
        return { stream: streamOf(toolStream('getCart', {})) as never };
      }
      if (/menu|search|find|খুঁজ/.test(normalized) || menuItems.length === 0) {
        return {
          stream: streamOf(toolStream('browseOrHighlightMenu', { query: 'popular' })) as never,
        };
      }

      const item =
        menuItems.find((entry) => !entry.soldOut && entry.requiredModifierCount === 0) ??
        menuItems.find((entry) => !entry.soldOut);
      if (!item) {
        return {
          stream: streamOf(
            textStream('Everything is sold out right now. Would you like a human?'),
          ) as never,
        };
      }

      return {
        stream: streamOf(
          toolStream('upsertCartItem', {
            menu_item_id: item.id,
            qty: /two|২/.test(normalized) ? 2 : 1,
            modifier_ids: item.modifiers.slice(0, 1).map((modifier) => modifier.id),
            notes: null,
            client_mutation_id: randomUUID(),
          }),
        ) as never,
      };
    },
    doGenerate: async () => ({
      content: [{ type: 'text', text: 'Okay.' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: usage(),
      warnings: [],
    }),
  }) as LanguageModel;
}
