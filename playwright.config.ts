import { defineConfig, devices } from '@playwright/test';

/**
 * Phase 4 smoke. Runs against the built apps served by `vite preview`, with the
 * real API (seeded Postgres + Redis) behind the Vite proxy.
 *
 * Set STAGING_URL to run the same specs through nginx instead (the production
 * topology); the app paths are identical (`/guest/`, `/staff/`, `/kds/`, `/admin/`).
 */
const apiPort = process.env.E2E_API_PORT ?? '3110';
const api = process.env.RMS_API_URL ?? `http://127.0.0.1:${apiPort}`;
const staging = process.env.STAGING_URL;

const servers = staging
  ? undefined
  : [
      {
        command: 'node services/api/dist/hono/main.js',
        url: `${api}/health`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          NODE_ENV: 'test',
          API_PORT: apiPort,
          // The worker is not part of the E2E stack; let the api relay so the
          // outbox → stream → socket path is exercised end to end.
          OUTBOX_RELAY_IN_API: 'true',
          HONO_SOCKET_EMITTER: 'true',
          // Specs sign in repeatedly as the seeded demo staff.
          LOGIN_RATE_LIMIT_PER_MIN: '1000',
        } as Record<string, string>,
      },
      {
        command: 'pnpm --filter @rms/guest-web preview',
        url: 'http://127.0.0.1:4101/guest/',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { RMS_API_URL: api } as Record<string, string>,
      },
      {
        command: 'pnpm --filter @rms/staff-app preview',
        url: 'http://127.0.0.1:4102/staff/',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { RMS_API_URL: api } as Record<string, string>,
      },
      {
        command: 'pnpm --filter @rms/kds-app preview',
        url: 'http://127.0.0.1:4103/kds/',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { RMS_API_URL: api } as Record<string, string>,
      },
      {
        command: 'pnpm --filter @rms/admin-web preview',
        url: 'http://127.0.0.1:4104/admin/',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { RMS_API_URL: api } as Record<string, string>,
      },
    ];

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: staging ?? 'http://127.0.0.1:4101',
    ignoreHTTPSErrors: true,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  ...(servers ? { webServer: servers } : {}),
});
