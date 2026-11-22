/**
 * Worker environment contract (ADR-003, AGENTS §5C).
 *
 * The worker connects as `rms_app` (no BYPASSRLS), so every tenant query goes
 * through `withTenantClient`. Missing required endpoints fail fast at boot.
 */
import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');

const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().optional(),
);
const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().optional(),
);

export const workerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  WORKER_METRICS_PORT: z.coerce.number().int().min(1).max(65_535).default(3101),

  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(200),
  OUTBOX_BATCH: z.coerce.number().int().positive().max(1_000).default(100),
  /** First-boot stream cursor: `$` (live only) or `0` (replay history). */
  WORKER_STREAM_START_ID: z.enum(['$', '0']).default('$'),
  WORKER_STREAM_BLOCK_MS: z.coerce.number().int().positive().default(1_000),
  WORKER_STREAM_CLAIM_IDLE_MS: z.coerce.number().int().positive().default(60_000),
  DEDUPE_TTL_SECONDS: z.coerce.number().int().positive().default(172_800),
  DLQ_MAX_ATTEMPTS: z.coerce.number().int().positive().max(20).default(3),
  DLQ_RETENTION_DAYS: z.coerce.number().int().positive().default(30),

  PRINTER_ENDPOINTS: z.string().default(''),
  PRINT_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),

  NOTIFY_SINK: z.enum(['redis', 'http', 'noop']).default('noop'),
  NOTIFY_LIST_KEY: z.string().default('rms:notify:outbox'),
  EMAIL_WEBHOOK_URL: optionalUrl,
  WHATSAPP_API_URL: optionalUrl,
  WHATSAPP_API_TOKEN: optionalString,
  NOTIFY_FROM: z.string().default('no-reply@rms.local'),

  LOYALTY_POINTS_PER_CURRENCY_UNIT: z.coerce.number().positive().default(1),
  LOYALTY_SILVER_POINTS: z.coerce.number().int().nonnegative().default(1_000),
  LOYALTY_GOLD_POINTS: z.coerce.number().int().nonnegative().default(5_000),
  REPORT_ROLLUP_TTL_DAYS: z.coerce.number().int().positive().default(90),

  RETENTION_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  OUTBOX_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
  VOICE_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  RETENTION_ENABLED: booleanString.default('true'),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid worker environment: ${issues}`);
  }
  return result.data;
}
