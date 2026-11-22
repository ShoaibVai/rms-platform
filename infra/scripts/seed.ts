#!/usr/bin/env node
/**
 * Demo/staging fixture entry point required by the repo docs.
 * The implementation lives in packages/db/scripts/seed.ts (Prisma-typed).
 *
 * Run: pnpm db:seed
 * or:  tsx infra/scripts/seed.ts
 */
import { runSeed } from '../../packages/db/scripts/seed.js';

await runSeed();
