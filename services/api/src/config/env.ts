/**
 * Environment contract for the api process.
 *
 * Fail fast at boot: a missing secret must never degrade into a silent default
 * (AGENTS §5H, TEC-09). Values are validated once and injected everywhere through
 * `AppConfig`.
 */
import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_PRIVATE_KEY: z.string().min(1, 'JWT_PRIVATE_KEY (base64 PKCS#8 PEM) is required'),
  JWT_PUBLIC_KEY: z.string().min(1, 'JWT_PUBLIC_KEY (base64 SPKI PEM) is required'),
  GUEST_TOKEN_SECRET: z.string().min(32),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),
  JWT_ISSUER: z.string().default('rms'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(1_209_600),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),
  GUEST_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(60),
  /** Login attempts per minute per IP+email (TEC-09). Lowered for tests via env only. */
  LOGIN_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(5),
  /** Phase 3: the worker owns the relay; this is a rollback switch only. */
  OUTBOX_RELAY_IN_API: booleanString.default('false'),
  /** Set by the Hono container from `HONO_SOCKET_EMITTER`; defaults to on. */
  SOCKET_EMITTER_ENABLED: booleanString.default('true'),
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(200),
  /** Consumer group for the stream→socket bridge; one per deployment. */
  SOCKET_CONSUMER_GROUP: z.string().default('api-sockets'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  SUPPORT_URL: z.string().url().default('https://rms.example/support'),
  /**
   * MGT-16 / UI-31: optional pin for the public guest origin. Leave it unset
   * (the default) and QR sheets derive the origin from the request, so the
   * printed link always matches the hosted domain. Empty means unset.
   */
  PUBLIC_BASE_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().url().optional(),
  ),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid API environment: ${issues}`);
  }
  return result.data;
}
