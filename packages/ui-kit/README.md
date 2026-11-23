# ui-kit - shared React component library

One component set for all four apps; WCAG 2.1 AA (UI-44) is a component-level guarantee, not an app-level afterthought.

Consumed as TypeScript source (`@rms/ui-kit` → `src/index.ts`); apps bundle it with Vite.

## Exports

| Module           | What it provides                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `api.ts`         | `createApiClient` (RFC 9457 problems, `Idempotency-Key` on mutations, auth header), `ApiError`, `problemText`              |
| `realtime.ts`    | `connectRealtime` — typed `EventEnvelope` subscription, `last_event_id` replay, `state.resync` snapshot signal (ADR-002)   |
| `outbox.ts`      | `Outbox` — Dexie mutation outbox: enqueue, ordered flush, terminal-4xx handling, pending count events (ADR-006)            |
| `hooks.ts`       | `useOnline`, `useHashRoute`, `useOutboxCount`, `useOutboxFlush`, `useNow`                                                  |
| `money.ts`       | `formatMoney` (decimal strings, bn numerals), `addMoney`, `multiplyMoney` — no floats                                      |
| `i18n.ts`        | `t`, `pickI18n` (bn/en), `Locale`                                                                                          |
| `components.tsx` | Button, Card, Badge, Field, Stat, Spinner, Skeleton, EmptyState, ErrorState, ConnectivityBanner, AllergyCallout, TicketAge |
| `styles.css`     | Design tokens (dark default, `.theme-light` for admin) and component classes                                               |

## Behaviour that is contractual

- Every mutation gets an `Idempotency-Key`; the outbox reuses the original key on replay.
- Reconnect re-reads the cursor so a dropped socket replays from the last event the client saw.
- Offline state is never hidden: `ConnectivityBanner` shows the pending count whenever it is non-zero.
- Money is formatted from the decimal string; no `Number` arithmetic on amounts.

## Tests

`pnpm test` covers money formatting and outbox replay (fake-indexeddb). The browser
behaviour is covered by `tests/e2e` (Playwright).
