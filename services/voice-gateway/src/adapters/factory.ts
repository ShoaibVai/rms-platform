import type { VoiceEnv } from '../config/env.js';
import type { VoiceProviderOverrides } from '@rms/shared-types';
import type { AdapterSet } from './types.js';
import { DeepgramSttAdapter } from './stt/deepgram.js';
import { WhisperHttpSttAdapter } from './stt/whisper-http.js';
import { FakeSttAdapter } from './stt/fake.js';
import { OpenAiCompatibleLlmAdapter } from './llm/openai-compatible.js';
import { FakeLlmAdapter } from './llm/fake.js';
import { ElevenLabsTtsAdapter } from './tts/elevenlabs.js';
import { PiperHttpTtsAdapter } from './tts/piper-http.js';
import { FakeTtsAdapter } from './tts/fake.js';

function pick<T extends string>(override: string | undefined, fallback: T, supported: T[]): T {
  const value = override ?? fallback;
  if (!supported.includes(value as T)) {
    throw new Error(`unsupported provider "${value}" (expected one of ${supported.join(', ')})`);
  }
  return value as T;
}

/**
 * Build a fresh adapter set per session (STT is stateful). Provider ids may be
 * overridden by `branches.voice_config.providers`; the call sites never branch
 * on a vendor. ADR-005.
 */
export function createAdapters(
  env: VoiceEnv,
  overrides: VoiceProviderOverrides,
  menuItems: Array<{ id: string; name: string; requiredModifierCount: number }>,
  locale: string,
): AdapterSet {
  const sttId = pick(overrides.stt, env.STT_PROVIDER, ['deepgram', 'whisper-local', 'fake']);
  const llmId = pick(overrides.llm, env.LLM_PROVIDER, ['openai', 'fake']);
  const ttsId = pick(overrides.tts, env.TTS_PROVIDER, ['elevenlabs', 'piper-local', 'fake']);

  const stt =
    sttId === 'deepgram'
      ? new DeepgramSttAdapter(env.DEEPGRAM_API_KEY, env.DEEPGRAM_WS_URL)
      : sttId === 'whisper-local'
        ? new WhisperHttpSttAdapter(env.WHISPER_URL)
        : new FakeSttAdapter(env.FAKE_STT_TEXT, env.FAKE_STT_CONFIDENCE);

  const llm =
    llmId === 'openai'
      ? new OpenAiCompatibleLlmAdapter({
          baseUrl: env.LLM_BASE_URL,
          apiKey: env.LLM_API_KEY,
          model: env.LLM_MODEL,
        })
      : new FakeLlmAdapter(menuItems, { locale });

  const tts =
    ttsId === 'elevenlabs'
      ? new ElevenLabsTtsAdapter({
          baseUrl: env.ELEVENLABS_BASE_URL,
          apiKey: env.ELEVENLABS_API_KEY,
          voiceId: env.ELEVENLABS_VOICE_ID,
          modelId: env.ELEVENLABS_MODEL_ID,
        })
      : ttsId === 'piper-local'
        ? new PiperHttpTtsAdapter(env.PIPER_URL)
        : new FakeTtsAdapter();

  return { stt, llm, tts, providers: { stt: sttId, llm: llmId, tts: ttsId } };
}
