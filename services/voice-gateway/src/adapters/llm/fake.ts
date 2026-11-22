import { randomUUID } from 'node:crypto';
import type { LLMAdapter, LlmMessage, LlmResult, LlmTool, LlmToolCall } from '../types.js';

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
};

function quantityFrom(text: string): number {
  const digit = /\b(\d{1,2})\b/.exec(text);
  if (digit?.[1]) return Math.max(1, Number(digit[1]));
  for (const [word, value] of Object.entries(NUMBER_WORDS)) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(text)) return value;
  }
  return 1;
}

/**
 * Deterministic tool-calling model for recorded contract tests and local
 * development. It exercises the same orchestrator path as a real provider.
 */
export class FakeLlmAdapter implements LLMAdapter {
  constructor(
    private readonly menuItems: Array<{
      id: string;
      name: string;
      requiredModifierCount: number;
    }>,
    private readonly options: { locale?: string } = {},
  ) {}

  async complete(input: { messages: LlmMessage[]; tools: LlmTool[] }): Promise<LlmResult> {
    const last = input.messages[input.messages.length - 1];
    if (!last) return { text: 'How can I help?', toolCalls: [] };

    if (last.role === 'tool') {
      return {
        text:
          this.options.locale === 'bn'
            ? 'ঠিক আছে, আপডেট করা হয়েছে।'
            : 'Done — your cart is updated.',
        toolCalls: [],
      };
    }

    const userText =
      [...input.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
    const normalized = userText.toLowerCase();

    const call = (name: string, args: Record<string, unknown>): LlmToolCall => ({
      id: randomUUID(),
      name,
      arguments: args,
    });

    if (/human|help|staff|वेटर|মানুষ/.test(normalized)) {
      return { text: '', toolCalls: [call('request_human', { reason: userText })] };
    }
    if (/checkout|check out|pay|bill|পেমেন্ট/.test(normalized)) {
      return { text: '', toolCalls: [call('checkout', {})] };
    }
    if (/cart|what did i|আমার অর্ডার/.test(normalized)) {
      return { text: '', toolCalls: [call('get_cart', {})] };
    }
    if (/menu|search|find|খুঁজ/.test(normalized) || this.menuItems.length === 0) {
      return { text: '', toolCalls: [call('search_menu', { query: userText })] };
    }

    const item =
      this.menuItems.find((entry) => entry.requiredModifierCount === 0) ?? this.menuItems[0];
    if (!item) return { text: 'What would you like to order?', toolCalls: [] };
    return {
      text: '',
      toolCalls: [
        call('add_item', {
          menu_item_id: item.id,
          qty: quantityFrom(userText),
          notes: null,
        }),
      ],
    };
  }
}
