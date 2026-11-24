import type { VoiceServerFrame } from '@rms/shared-types';

/**
 * SCR-02 (CUS-11): one WebSocket per voice session. Binary frames are PCM16
 * 16 kHz mono; JSON frames are the shared `VoiceServerFrame` contract.
 */

const CAPTURE_WORKLET = `
class PcmCapture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel);
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
`;

export interface VoiceClientOptions {
  token: string;
  locale: 'en' | 'bn';
  onFrame: (frame: VoiceServerFrame) => void;
  onClose?: (event: CloseEvent) => void;
}

function toInt16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index] ?? 0));
    pcm[index] = value < 0 ? value * 0x8000 : value * 0x7fff;
  }
  return pcm;
}

function pcm16ToAudioBuffer(context: AudioContext, chunks: Uint8Array[]): AudioBuffer | null {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  if (total < 2) return null;
  const bytes = new Uint8Array(total - (total % 2));
  let offset = 0;
  for (const chunk of chunks) {
    const room = bytes.length - offset;
    if (room <= 0) break;
    bytes.set(chunk.subarray(0, Math.min(chunk.byteLength, room)), offset);
    offset += chunk.byteLength;
  }
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(bytes.length / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getInt16(index * 2, true) / 0x8000;
  }
  const buffer = context.createBuffer(1, samples.length, 16_000);
  buffer.copyToChannel(samples, 0);
  return buffer;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export class VoiceClient {
  private ws: WebSocket | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private worklet: AudioWorkletNode | null = null;
  private capturing = false;
  private ttsFake = false;
  private ttsChunks: Uint8Array[] = [];
  private readonly sources = new Set<AudioBufferSourceNode>();
  private closed = false;

  constructor(private readonly options: VoiceClientOptions) {}

  async connect(): Promise<void> {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/voice/stream?token=${encodeURIComponent(
      this.options.token,
    )}&locale=${this.options.locale}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      const onOpen = (): void => {
        ws.removeEventListener('error', onError);
        resolve();
      };
      const onError = (): void => {
        ws.removeEventListener('open', onOpen);
        reject(new Error('Could not reach the voice waiter.'));
      };
      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });
    });

    ws.addEventListener('message', (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      const frame = parsed as VoiceServerFrame;
      if (frame.type === 'session.ready') {
        this.ttsFake = frame.providers?.tts === 'fake';
      }
      if (frame.type === 'tts.audio') {
        this.handleTts(frame.audio_base64, frame.final);
      }
      this.options.onFrame(frame);
    });

    ws.addEventListener('close', (event) => {
      this.closed = true;
      this.stopCapture();
      this.options.onClose?.(event);
    });
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private send(payload: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload));
  }

  /** Called on the first tap (user gesture) so the AudioContext can start. */
  async startCapture(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Voice session is not connected.');
    }
    if (!this.context) {
      this.context = new AudioContext({ sampleRate: 16_000 });
      const url = URL.createObjectURL(
        new Blob([CAPTURE_WORKLET], { type: 'application/javascript' }),
      );
      await this.context.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
    }
    if (!this.stream) {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const source = this.context.createMediaStreamSource(this.stream);
      const worklet = new AudioWorkletNode(this.context, 'pcm-capture');
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (!this.capturing) return;
        const pcm = toInt16(event.data);
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm.buffer);
      };
      const mute = this.context.createGain();
      mute.gain.value = 0;
      source.connect(worklet).connect(mute).connect(this.context.destination);
      this.worklet = worklet;
    }
    await this.context.resume();
    this.stopSpeaking();
    this.capturing = true;
    this.send({ type: 'audio.start', sample_rate: 16_000 });
  }

  stopCapture(): void {
    if (!this.capturing) return;
    this.capturing = false;
    this.send({ type: 'audio.end' });
  }

  sendText(text: string): void {
    const value = text.trim();
    if (!value) return;
    this.stopSpeaking();
    this.send({ type: 'text.input', text: value });
  }

  /** UI-13: write the allergy chips to the server-side cart. */
  setAllergens(allergens: string[]): void {
    this.send({ type: 'filters.set', allergens });
  }

  /** SCR-02: deterministic checkout button. */
  checkout(): void {
    this.send({ type: 'checkout' });
  }

  bargeIn(): void {
    this.stopSpeaking();
    this.send({ type: 'barge_in' });
  }

  private handleTts(base64: string, final: boolean): void {
    if (this.ttsFake) {
      if (final) this.ttsChunks = [];
      return;
    }
    if (base64) this.ttsChunks.push(decodeBase64(base64));
    if (!final) return;
    const chunks = this.ttsChunks;
    this.ttsChunks = [];
    if (!this.context || chunks.length === 0) return;
    const buffer = pcm16ToAudioBuffer(this.context, chunks);
    if (!buffer) return;
    void this.context.resume();
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.onended = () => this.sources.delete(source);
    this.sources.add(source);
    source.start();
  }

  private stopSpeaking(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // already ended
      }
    }
    this.sources.clear();
    this.ttsChunks = [];
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopCapture();
    this.stopSpeaking();
    this.send({ type: 'session.close' });
    this.ws?.close(1000, 'client closed');
    this.ws = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.worklet?.disconnect();
    this.worklet = null;
    void this.context?.close();
    this.context = null;
  }
}
