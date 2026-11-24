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

export interface TTSAdapter {
  synthesize(
    text: string,
    options: { locale: string; signal?: AbortSignal },
  ): AsyncIterable<Buffer>;
  close(): Promise<void>;
}

/**
 * The LLM is no longer an adapter: `@rms/ai` owns the model + tool loop via the
 * Vercel AI SDK (ADR-012). Provider ids still travel in this set for telemetry.
 */
export interface AdapterSet {
  stt: STTAdapter;
  tts: TTSAdapter;
  providers: { stt: string; llm: string; tts: string };
}
