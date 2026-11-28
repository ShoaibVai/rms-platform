# Toolchain gate fixes — 2026-11-28

Record of the three gate failures reported after the guest hero / dynamic QR change
(AGENTS §9.3: stop on red, report, propose, wait for approval). All three are fixed;
this file keeps the root cause and verification for the next person who sees the
symptom again.

| # | Gate | Symptom before | Change | Verified by |
| --- | --- | --- | --- | --- |
| 1 | `pnpm typecheck` | `tests/e2e/offline-replay.spec.ts(34,54): error TS2339: Property 'serviceWorker' does not exist on type 'Navigator'` | New `tests/e2e/tsconfig.json` with `DOM` libs; root `tsconfig.json` excludes `tests/e2e/**`; root `typecheck` runs both projects | `pnpm typecheck` green (types + all 11 workspaces) |
| 2 | `pnpm lint` | `FATAL ERROR: Ineffective mark-compacts near heap limit` (exit 134) | `lint` script runs ESLint through `node --max-old-space-size=4096` | `pnpm lint` exits 0 (0 errors, 81 pre-existing warnings) |
| 3 | `pnpm --filter @rms/api test` | `No test files found, exiting with code 1` | `test` script is now `vitest run --root ../.. services/api/src` (same form as `worker` / `voice-gateway`) | 10 files / 38 tests pass |

## Why each fix is shaped that way

**1 — DOM types only for E2E.** `tsconfig.base.json` is `lib: ["ES2022"]` on purpose:
`services/api`, `worker` and `voice-gateway` must not compile browser globals. The
root `tsconfig.json` also includes `tests/**/*.ts`, so the Playwright specs were
compiled without DOM and fell back to the minimal `navigator` declared by
`@types/node`. Keeping a dedicated project (`tests/e2e/tsconfig.json`) gives the
specs `document`, `navigator.serviceWorker`, IndexedDB and friends without weakening
the services.

**2 — heap, not new ignores.** The failure is the composite type-aware program
(`parserOptions.projectService: true`), not a runaway directory. Raising the heap on
the ESLint process fixes it without hiding files; `--cache` remains an optional
speed-up if the run feels slow locally.

**3 — one convention, not a special case.** The package-level script previously
assumed the repo root as CWD, which is not how `pnpm --filter` invokes it. Delegating
root selection to Vitest (`--root ../..`) matches the sibling services.

## Follow-up applied (2026-11-28)

- The 81 `@typescript-eslint/consistent-type-imports` warnings were cleared with
  `eslint --fix` plus `prettier --write` across 27 `services/api` files (type-only
  imports; no runtime change). `pnpm lint` now reports **0 problems**.
- CI already ran all three commands successfully; these were local-gate regressions.
