/**
 * Load the monorepo-root .env for CLI scripts.
 * `pnpm --filter @rms/db` runs with cwd=packages/db, so dotenv's default lookup
 * would miss the root file.
 */
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });
