import type { TTSAdapter } from '../types.js';

/** Deterministic PCM-ish bytes for tests; never played by a real client. */
export class FakeTtsAdapter implements TTSAdapter {
  private sequence = 0;

  async *synthesize(
    text: string,
    options: { locale: string; signal?: AbortSignal },
  ): AsyncIterable<Buffer> {
    void options;
    this.sequence += 1;
    // Split at sentence boundaries to exercise the streaming path.
    const chunks = text.split(/(?<=[.!?])\s+/).filter(Boolean);
    for (const chunk of chunks.length > 0 ? chunks : [text]) {
      if (options.signal?.aborted) return;
      yield Buffer.from(chunk, 'utf8');
    }
  }

  async close(): Promise<void> {
    // no resources
  }

  get synthesizedChunks(): number {
    return this.sequence;
  }
}
