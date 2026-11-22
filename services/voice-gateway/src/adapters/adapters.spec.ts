import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { DeepgramSttAdapter } from './stt/deepgram.js';
import { WhisperHttpSttAdapter } from './stt/whisper-http.js';
import { OpenAiCompatibleLlmAdapter } from './llm/openai-compatible.js';
import { ElevenLabsTtsAdapter } from './tts/elevenlabs.js';

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function httpServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<number> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as AddressInfo).port;
}

function waitFor<T>(
  register: (resolve: (value: T) => void) => void,
  timeoutMs = 3_000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('timed out waiting for adapter output')),
      timeoutMs,
    );
    register((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

describe('recorded adapter contracts (ADR-005)', () => {
  it('parses the recorded Deepgram interim + final stream', async () => {
    const messages = JSON.parse(fixture('deepgram-stream.json').toString()) as unknown[];
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resolve());
        }),
    );
    server.on('connection', (socket) => {
      setTimeout(() => {
        for (const message of messages) socket.send(JSON.stringify(message));
      }, 30);
    });
    const port = (server.address() as AddressInfo).port;

    const partials: string[] = [];
    const final = waitFor<string>((resolve) => {
      const adapter = new DeepgramSttAdapter('test-key', `ws://127.0.0.1:${port}`);
      void adapter
        .start({
          locale: 'en',
          sampleRate: 16_000,
          onPartial: (text) => partials.push(text),
          onFinal: (text) => {
            resolve(text);
            void adapter.close();
          },
          onError: () => undefined,
        })
        .then(() => adapter.pushAudio(Buffer.from([0, 1, 2, 3])));
    });

    await expect(final).resolves.toBe('I would like two chicken biryanis.');
    expect(partials).toContain('i would like');
  });

  it('parses the recorded whisper HTTP final', async () => {
    const body = fixture('whisper-final.json');
    const port = await httpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(body);
    });

    const final = waitFor<string>((resolve) => {
      const adapter = new WhisperHttpSttAdapter(`http://127.0.0.1:${port}`);
      void adapter
        .start({
          locale: 'en',
          sampleRate: 16_000,
          onPartial: () => undefined,
          onFinal: (text) => resolve(text),
          onError: () => undefined,
        })
        .then(async () => {
          adapter.pushAudio(Buffer.alloc(320));
          await adapter.endTurn();
        });
    });

    await expect(final).resolves.toBe('two chicken biryanis please');
  });

  it('maps the recorded OpenAI-compatible tool call', async () => {
    const body = fixture('openai-tool-call.json');
    const port = await httpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(body);
    });
    const adapter = new OpenAiCompatibleLlmAdapter({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'test-key',
      model: 'recorded-model',
    });
    const result = await adapter.complete({
      messages: [{ role: 'user', content: 'two chicken biryanis' }],
      tools: [],
    });

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.name).toBe('add_item');
    expect(result.toolCalls[0]?.arguments).toEqual({
      menu_item_id: '00000000-0000-4000-8000-000000000201',
      qty: 2,
      notes: null,
    });
  });

  it('streams the recorded ElevenLabs audio chunks', async () => {
    const payload = fixture('tts-chunks.txt').toString().trim();
    const chunks = payload.split('|');
    const port = await httpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'audio/pcm' });
      response.write(chunks[0] ?? '');
      setTimeout(() => {
        response.write(chunks[1] ?? '');
        response.end(chunks[2] ?? '');
      }, 20);
    });
    const adapter = new ElevenLabsTtsAdapter({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'test-key',
      voiceId: 'voice',
      modelId: 'model',
    });

    const received: string[] = [];
    for await (const chunk of adapter.synthesize('Hello there.', { locale: 'en' })) {
      received.push(chunk.toString());
    }
    expect(received.join('')).toBe('AUDIO-CHUNK-1AUDIO-CHUNK-2AUDIO-CHUNK-3');
  });
});
