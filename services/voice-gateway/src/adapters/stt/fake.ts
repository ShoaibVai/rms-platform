import type { STTAdapter, SttStartOptions } from '../types.js';

/** Deterministic STT for CI and local development without a provider account. */
export class FakeSttAdapter implements STTAdapter {
  private events: SttStartOptions | null = null;

  constructor(
    private readonly text: string,
    private readonly confidence: number,
  ) {}

  async start(options: SttStartOptions): Promise<void> {
    this.events = options;
  }

  pushAudio(chunk: Buffer): void {
    if (chunk.length > 0) this.events?.onPartial(this.text, this.confidence);
  }

  async endTurn(): Promise<void> {
    this.events?.onFinal(this.text, this.confidence);
  }

  async close(): Promise<void> {
    this.events = null;
  }
}
