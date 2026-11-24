import { hc } from 'hono/client';
import type { ApplyGlobalResponse, InferRequestType, InferResponseType } from 'hono/client';
import type { ProblemDetails } from '@rms/shared-types';
import type { AppType } from '@rms/api/hono';

/**
 * Typed RPC client over the Hono `AppType` (ADR-015).
 *
 * `hc` supplies path/response types and URL building; this wrapper adds the two
 * cross-cutting rules the generated client does not know about: the bearer token
 * from the caller and an `Idempotency-Key` on every mutation (AGENTS §5E).
 * Offline mutations still go through `createApiClient` + the Dexie outbox — `hc`
 * is the typed read/online surface, not the queue.
 */

export interface RmsClientOptions {
  /** Empty string keeps requests same-origin (nginx / Vite proxy). */
  baseUrl?: string;
  token?: () => string | null;
  /** Injected for tests; defaults to the platform `fetch`. */
  fetch?: typeof fetch;
}

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** Error responses are produced by the central `onError` handler, not per route. */
type ProblemDefinition = {
  400: { json: ProblemDetails };
  401: { json: ProblemDetails };
  403: { json: ProblemDetails };
  404: { json: ProblemDetails };
  409: { json: ProblemDetails };
  429: { json: ProblemDetails };
  500: { json: ProblemDetails };
};

export type RmsApp = ApplyGlobalResponse<AppType, ProblemDefinition>;

export function createRmsClient(options: RmsClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  const transport = options.fetch ?? fetch;

  const withWireRules: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const token = options.token?.() ?? null;
    if (token) headers.set('authorization', `Bearer ${token}`);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (MUTATING.has(method) && !headers.has('idempotency-key')) {
      headers.set('idempotency-key', crypto.randomUUID());
    }
    return transport(input, { ...init, headers, credentials: 'same-origin' });
  };

  return hc<RmsApp>(baseUrl, { fetch: withWireRules });
}

/**
 * Precomputed once (ADR-015): a large route union costs IDE time if every call
 * site re-instantiates it.
 */
export type RmsClient = ReturnType<typeof createRmsClient>;

/** Request/response helpers for code that stores a client method in a variable. */
export type RpcRequest<T> = InferRequestType<T>;
export type RpcResponse<T, S extends 200 | 201 | 202 | 204 = 200> = InferResponseType<T, S>;
