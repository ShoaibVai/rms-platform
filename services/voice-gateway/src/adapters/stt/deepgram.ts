import WebSocket from 'ws';
import type { STTAdapter, SttStartOptions } from '../types.js';

interface DeepgramAlternative {
  transcript?: string;
  confidence?: number;
}

interface DeepgramMessage {
  type?: string;
  is_final?: boolean;
  channel?: { alternatives?: DeepgramAlternative[] };
}

/**
 * Deepgram streaming adapter (ADR-005 default). Interim results drive barge-in
 * and partial transcripts; finals are emitted on `is_final`.
 */
export class DeepgramSttAdapter implements STTAdapter {
  private socket: WebSocket | null = null;
  private events: SttStartOptions | null = null;

  constructor(
    private readonly apiKey: string | undefined,
    private readonly baseUrl: string,
  ) {}

  async start(options: SttStartOptions): Promise<void> {
    if (!this.apiKey) throw new Error('DEEPGRAM_API_KEY is required for the deepgram STT adapter');
    this.events = options;

    const query = new URLSearchParams({
      encoding: 'linear16',
      sample_rate: String(options.sampleRate),
      language: options.locale === 'bn' ? 'bn' : 'en',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      vad_events: 'true',
    });
    const socket = new WebSocket(`${this.baseUrl}?${query.toString()}`, {
      headers: { Authorization: `Token ${this.apiKey}` },
    });
    this.socket = socket;

    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', (error) => reject(error));
    });

    socket.on('message', (data: WebSocket.RawData) => {
      try {
        const message = JSON.parse(data.toString()) as DeepgramMessage;
        if (message.type !== 'Results') return;
        const alternative = message.channel?.alternatives?.[0];
        const transcript = alternative?.transcript?.trim();
        if (!transcript) return;
        const confidence = alternative?.confidence ?? null;
        if (message.is_final) options.onFinal(transcript, confidence);
        else options.onPartial(transcript, confidence);
      } catch (error) {
        options.onError(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.on('error', (error) => options.onError(error));
    socket.on('close', () => {
      if (this.events === options) this.socket = null;
    });
  }

  pushAudio(chunk: Buffer): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(chunk);
  }

  async endTurn(): Promise<void> {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'Finalize' }));
    }
  }

  async close(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'CloseStream' }));
    }
    socket.close();
  }
}
