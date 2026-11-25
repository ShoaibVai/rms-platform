import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.spec.ts', 'services/**/*.spec.ts', 'tests/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/e2e/**'],
    environment: 'node',
    // Integration files share one seeded DB and log in as the same demo staff;
    // keep the production login budget (5/min) out of the harness. Spawned API
    // children inherit this env.
    env: { LOGIN_RATE_LIMIT_PER_MIN: '1000' },
    testTimeout: 30_000,
    hookTimeout: 30_000,
    reporters: 'default',
  },
});
