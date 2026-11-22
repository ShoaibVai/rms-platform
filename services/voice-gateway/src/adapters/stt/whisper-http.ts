import type { STTAdapter, SttStartOptions } from '../types.js';

function wavFromPcm16(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Self-hosted faster-whisper fallback. It is not streaming (no interim
 * results), which is why Deepgram remains the default; the interface is the
 * same so the choice is config-only.
 */
export class WhisperHttpSttAdapter implements STTAdapter {
  private events: SttStartOptions | null = null;
  private chunks: Buffer[] = [];

  constructor(private readonly url: string | undefined) {}

  async start(options: SttStartOptions): Promise<void> {
    if (!this.url) throw new Error('WHISPER_URL is required for the whisper-local STT adapter');
    this.events = options;
    this.chunks = [];
  }

  pushAudio(chunk: Buffer): void {
    this.chunks.push(Buffer.from(chunk));
  }

  async endTurn(): Promise<void> {
    if (!this.url || !this.events) return;
    const audio = wavFromPcm16(Buffer.concat(this.chunks), 16_000);
    this.chunks = [];
    const response = await fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'audio/wav',
        accept: 'application/json',
      },
      body: audio,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`whisper endpoint returned ${response.status}`);
    const body = (await response.json()) as { text?: string };
    if (body.text) this.events.onFinal(body.text.trim(), null);
  }

  async close(): Promise<void> {
    this.events = null;
    this.chunks = [];
  }
}
