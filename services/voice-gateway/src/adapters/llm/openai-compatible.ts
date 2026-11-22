import type { LLMAdapter, LlmMessage, LlmResult, LlmTool, LlmToolCall } from '../types.js';

interface OpenAiToolCall {
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface OpenAiMessage {
  content?: string | null;
  tool_calls?: OpenAiToolCall[];
}

interface OpenAiResponse {
  choices?: Array<{ message?: OpenAiMessage }>;
}

function toOpenAiMessage(message: LlmMessage): Record<string, unknown> {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.content };
  }
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

/** OpenAI-compatible chat-completions with function calling (ADR-005). */
export class OpenAiCompatibleLlmAdapter implements LLMAdapter {
  constructor(
    private readonly options: {
      baseUrl: string;
      apiKey: string | undefined;
      model: string;
    },
  ) {}

  async complete(input: {
    messages: LlmMessage[];
    tools: LlmTool[];
    signal?: AbortSignal;
  }): Promise<LlmResult> {
    if (!this.options.apiKey) {
      throw new Error('LLM_API_KEY is required for the openai-compatible LLM adapter');
    }
    const response = await fetch(`${this.options.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.options.model,
        messages: input.messages.map(toOpenAiMessage),
        tools: input.tools.map((tool) => ({
          type: 'function',
          function: tool,
        })),
        tool_choice: 'auto',
        temperature: 0.2,
      }),
      signal: input.signal ?? AbortSignal.timeout(12_000),
    });

    if (!response.ok) throw new Error(`llm endpoint returned ${response.status}`);
    const body = (await response.json()) as OpenAiResponse;
    const message = body.choices?.[0]?.message;
    if (!message) throw new Error('llm response has no message');

    const toolCalls: LlmToolCall[] = (message.tool_calls ?? []).map((call, index) => {
      let args: unknown = {};
      try {
        args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        args = {};
      }
      return {
        id: call.id ?? `call_${index}`,
        name: call.function?.name ?? '',
        arguments: args,
      };
    });

    return { text: message.content ?? '', toolCalls };
  }
}
