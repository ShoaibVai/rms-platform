/**
 * Voice-gateway environment contract (ADR-005). Provider ids are defaults;
 * `branches.voice_config.providers` overrides them per branch at bootstrap.
 */
import { z } from 'zod';

export const providerIds = {
  stt: ['deepgram', 'whisper-local', 'fake'],
  llm: ['openai', 'fake'],
  tts: ['elevenlabs', 'piper-local', 'fake'],
} as const;

const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().optional(),
);
const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().optional(),
);

export const voiceEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  VOICE_WS_PORT: z.coerce.number().int().min(1).max(65_535).default(3100),
  VOICE_METRICS_PORT: z.coerce.number().int().min(1).max(65_535).default(3102),
  REDIS_URL: z.string().min(1),
  API_INTERNAL_URL: z.string().url().default('http://localhost:3000/i'),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),

  STT_PROVIDER: z.enum(providerIds.stt).default('fake'),
  DEEPGRAM_API_KEY: optionalString,
  DEEPGRAM_WS_URL: z.string().default('wss://api.deepgram.com/v1/listen'),
  WHISPER_URL: optionalUrl,

  LLM_PROVIDER: z.enum(providerIds.llm).default('fake'),
  LLM_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  LLM_API_KEY: optionalString,
  LLM_MODEL: z.string().default('gpt-4o-mini'),

  TTS_PROVIDER: z.enum(providerIds.tts).default('fake'),
  ELEVENLABS_API_KEY: optionalString,
  ELEVENLABS_BASE_URL: z.string().url().default('https://api.elevenlabs.io'),
  ELEVENLABS_VOICE_ID: z.string().default('21m00Tcm4TlvDq8ikWAM'),
  ELEVENLABS_MODEL_ID: z.string().default('eleven_multilingual_v2'),
  PIPER_URL: optionalUrl,

  VOICE_MENU_GROUP: z.string().default('voice-gateway-menu'),
  /** ADR-013 §4: independent group so cart pushes never block menu 86s. */
  VOICE_CART_GROUP: z.string().default('voice-gateway-cart'),
  VOICE_MAX_ACTIVE_SECONDS: z.coerce.number().int().positive().default(1_800),
  FAKE_STT_TEXT: z.string().default('I would like two chicken biryani'),
  FAKE_STT_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.92),
});

export type VoiceEnv = z.infer<typeof voiceEnvSchema>;

export function loadVoiceEnv(source: NodeJS.ProcessEnv = process.env): VoiceEnv {
  const result = voiceEnvSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid voice-gateway environment: ${issues}`);
  }
  return result.data;
}
