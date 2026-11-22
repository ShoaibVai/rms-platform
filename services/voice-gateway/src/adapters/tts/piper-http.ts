import type { TTSAdapter } from '../types.js';

/** Self-hosted Piper HTTP TTS fallback; same sentence-chunk contract. */
export class PiperHttpTtsAdapter implements TTSAdapter {
  constructor(private readonly url: string | undefined) {}

  async *synthesize(
    text: string,
    options: { locale: string; signal?: AbortSignal },
  ): AsyncIterable<Buffer> {
    if (!this.url) throw new Error('PIPER_URL is required for the piper-local TTS adapter');
    const response = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'audio/pcm' },
      body: JSON.stringify({ text, locale: options.locale }),
      signal: options.signal ?? AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`piper endpoint returned ${response.status}`);
    if (!response.body) return;
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        if (value) yield Buffer.from(value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  async close(): Promise<void> {
    // stateless HTTP streaming
  }
}
