import type { TTSAdapter } from '../types.js';

export interface TtsStreamOptions {
  baseUrl: string;
  apiKey: string | undefined;
  voiceId: string;
  modelId: string;
}

async function* streamBody(response: Response): AsyncGenerator<Buffer> {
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

/** ElevenLabs streaming TTS (ADR-005 default), PCM 16 kHz for the WS channel. */
export class ElevenLabsTtsAdapter implements TTSAdapter {
  constructor(private readonly options: TtsStreamOptions) {}

  async *synthesize(
    text: string,
    options: { locale: string; signal?: AbortSignal },
  ): AsyncIterable<Buffer> {
    if (!this.options.apiKey) {
      throw new Error('ELEVENLABS_API_KEY is required for the elevenlabs TTS adapter');
    }
    const response = await fetch(
      `${this.options.baseUrl}/v1/text-to-speech/${this.options.voiceId}/stream?output_format=pcm_16000`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': this.options.apiKey,
          'content-type': 'application/json',
          accept: 'audio/pcm',
        },
        body: JSON.stringify({
          text,
          model_id: this.options.modelId,
          language_code: options.locale === 'bn' ? 'bn' : 'en',
        }),
        signal: options.signal ?? AbortSignal.timeout(12_000),
      },
    );
    if (!response.ok) throw new Error(`elevenlabs endpoint returned ${response.status}`);
    yield* streamBody(response);
  }

  async close(): Promise<void> {
    // stateless HTTP streaming
  }
}
