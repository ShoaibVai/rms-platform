/** Narrow provider interfaces (ADR-005). Vendor choice never leaks past these. */

export interface SttEvents {
  onPartial: (text: string, confidence: number | null) => void;
  onFinal: (text: string, confidence: number | null) => void;
  onError: (error: Error) => void;
}

export interface SttStartOptions extends SttEvents {
  locale: string;
  sampleRate: number;
}

export interface STTAdapter {
  start(options: SttStartOptions): Promise<void>;
  pushAudio(chunk: Buffer): void;
  endTurn(): Promise<void>;
  close(): Promise<void>;
}

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool';

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface LlmMessage {
  role: LlmRole;
  content: string;
  toolCallId?: string;
  toolCalls?: LlmToolCall[];
}

export interface LlmTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmResult {
  text: string;
  toolCalls: LlmToolCall[];
}

export interface LLMAdapter {
  complete(input: {
    messages: LlmMessage[];
    tools: LlmTool[];
    signal?: AbortSignal;
  }): Promise<LlmResult>;
}

export interface TTSAdapter {
  synthesize(
    text: string,
    options: { locale: string; signal?: AbortSignal },
  ): AsyncIterable<Buffer>;
  close(): Promise<void>;
}

export interface AdapterSet {
  stt: STTAdapter;
  llm: LLMAdapter;
  tts: TTSAdapter;
  providers: { stt: string; llm: string; tts: string };
}
