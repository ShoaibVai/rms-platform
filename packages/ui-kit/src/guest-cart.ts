import {
  cartSchema,
  guestQuickRepliesResponseSchema,
  type Cart,
  type Locale,
} from '@rms/shared-types';
import { ApiError, type ApiClient } from './api.js';
import type { Outbox, QueuedWrite } from './outbox.js';
import type { RmsClient, RpcRequest, RpcResponse } from './rpc.js';

/**
 * ADR-015 §3: the offline transport keeps `ApiClient`, but its request/response
 * types are derived from the Hono route chain via `InferRequestType` /
 * `InferResponseType` (re-exported as `RpcRequest` / `RpcResponse`). A route
 * change now breaks this file at compile time instead of at runtime.
 */
type GuestCartRoute = RmsClient['g']['cart'];
type GuestAgentRoute = RmsClient['g']['agent'];

export type GuestCartReadResponse = RpcResponse<GuestCartRoute['$get'], 200>;
export type GuestCartAddBody = RpcRequest<GuestCartRoute['items']['$post']>['json'];
export type GuestCartAddResponse = RpcResponse<GuestCartRoute['items']['$post'], 201>;
export type GuestCartPatchBody = RpcRequest<GuestCartRoute['items'][':lineId']['$patch']>['json'];
export type GuestCartPatchResponse = RpcResponse<GuestCartRoute['items'][':lineId']['$patch'], 200>;
export type GuestCartRemoveResponse = RpcResponse<
  GuestCartRoute['items'][':lineId']['$delete'],
  200
>;
export type GuestCartFiltersBody = RpcRequest<GuestCartRoute['filters']['$post']>['json'];
export type GuestCartFiltersResponse = RpcResponse<GuestCartRoute['filters']['$post'], 200>;
export type GuestCartCheckoutBody = RpcRequest<GuestCartRoute['checkout']['$post']>['json'];
export type GuestCartCheckoutResponse = RpcResponse<GuestCartRoute['checkout']['$post'], 201>;
export type GuestAgentQuickRepliesResponse = RpcResponse<
  GuestAgentRoute['quick-replies']['$get'],
  200
>;
export type GuestAgentTurnBody = RpcRequest<GuestAgentRoute['turns']['$post']>['json'];
export type GuestAgentTurnResponse = RpcResponse<GuestAgentRoute['turns']['$post'], 201>;

/**
 * Guest cart + agent clients (ADR-013, ADR-015 §3).
 *
 * These are thin wrappers over the existing `ApiClient` so every write keeps the
 * single transport, the `Idempotency-Key` injected there, and the Dexie replay
 * path: a caller either calls the client (online) or queues the same command with
 * `enqueueGuestCartWrite` (offline). Reads are parsed with `cartSchema`, so a wire
 * drift fails at the boundary instead of leaking into React state.
 */

export interface GuestCartClient {
  read(): Promise<GuestCartReadResponse>;
  add(body: GuestCartAddBody): Promise<GuestCartAddResponse>;
  patch(lineId: string, body: GuestCartPatchBody): Promise<GuestCartPatchResponse>;
  remove(lineId: string): Promise<GuestCartRemoveResponse>;
  setFilters(body: GuestCartFiltersBody): Promise<GuestCartFiltersResponse>;
  checkout(body: GuestCartCheckoutBody): Promise<GuestCartCheckoutResponse>;
}

function parseCart(value: unknown): Cart {
  return cartSchema.parse(value);
}

export function createGuestCartClient(api: ApiClient): GuestCartClient {
  return {
    read: async () => parseCart(await api.get<GuestCartReadResponse>('/g/cart')),
    add: async (body) => parseCart(await api.post<GuestCartAddResponse>('/g/cart/items', body)),
    patch: async (lineId, body) =>
      parseCart(
        await api.patch<GuestCartPatchResponse>(
          `/g/cart/items/${encodeURIComponent(lineId)}`,
          body,
        ),
      ),
    remove: async (lineId) =>
      parseCart(
        await api.delete<GuestCartRemoveResponse>(`/g/cart/items/${encodeURIComponent(lineId)}`),
      ),
    setFilters: async (body) =>
      parseCart(await api.post<GuestCartFiltersResponse>('/g/cart/filters', body)),
    checkout: (body) => api.post<GuestCartCheckoutResponse>('/g/cart/checkout', body),
  };
}

/** One command shape for both the online send and the offline replay. */
export type GuestCartWrite =
  | { kind: 'add'; body: GuestCartAddBody }
  | { kind: 'patch'; lineId: string; body: GuestCartPatchBody }
  | { kind: 'remove'; lineId: string }
  | { kind: 'filters'; body: GuestCartFiltersBody };

export function guestCartWritePath(write: GuestCartWrite): string {
  switch (write.kind) {
    case 'add':
      return '/g/cart/items';
    case 'patch':
      return `/g/cart/items/${encodeURIComponent(write.lineId)}`;
    case 'remove':
      return `/g/cart/items/${encodeURIComponent(write.lineId)}`;
    case 'filters':
      return '/g/cart/filters';
  }
}

/**
 * Queue a cart command for replay (ADR-006 §2). The outbox owns the
 * `Idempotency-Key`, ordering and terminal-4xx handling; this only maps the
 * command onto the wire. Returns the queued entry so the caller can tie its
 * optimistic overlay row to the exact key that will settle.
 */
export async function enqueueGuestCartWrite(
  outbox: Outbox,
  write: GuestCartWrite,
): Promise<QueuedWrite> {
  const path = guestCartWritePath(write);
  switch (write.kind) {
    case 'add':
      return outbox.enqueue({ method: 'POST', path, body: write.body, label: 'Add to cart' });
    case 'patch':
      return outbox.enqueue({
        method: 'PATCH',
        path,
        body: write.body,
        label: 'Update cart line',
      });
    case 'remove':
      return outbox.enqueue({ method: 'DELETE', path, label: 'Remove cart line' });
    case 'filters':
      return outbox.enqueue({
        method: 'POST',
        path,
        body: write.body,
        label: 'Update cart filters',
      });
  }
}

export interface GuestAgentClient {
  quickReplies(locale: Locale): Promise<GuestAgentQuickRepliesResponse>;
  /** Appends a typed turn to the guest's **active** voice session (UI-16). */
  turn(body: GuestAgentTurnBody): Promise<GuestAgentTurnResponse>;
}

export function createGuestAgentClient(api: ApiClient): GuestAgentClient {
  return {
    quickReplies: async (locale) =>
      guestQuickRepliesResponseSchema.parse(
        await api.get<GuestAgentQuickRepliesResponse>(`/g/agent/quick-replies?locale=${locale}`),
      ),
    turn: (body) => api.post<GuestAgentTurnResponse>('/g/agent/turns', body),
  };
}

function problemSlug(error: unknown): string | null {
  if (!(error instanceof ApiError) || !error.problem) return null;
  const type = error.problem.type;
  if (typeof type !== 'string') return null;
  const slug = type.split('/').pop();
  return slug && slug.length > 0 ? slug : null;
}

function problemExtension(error: unknown, key: string): unknown {
  if (!(error instanceof ApiError) || !error.problem) return undefined;
  return (error.problem as unknown as Record<string, unknown>)[key];
}

/** `409 stale-cart` — the cart moved under the client (ADR-013 §5). */
export function isStaleCart(error: unknown): boolean {
  return problemSlug(error) === 'stale-cart';
}

/** `409 voice-session-required` — a turn was posted with no open WS session. */
export function isVoiceSessionRequired(error: unknown): boolean {
  return problemSlug(error) === 'voice-session-required';
}

/** `current_version` from a `stale-cart` problem, when the server sent one. */
export function staleCartVersion(error: unknown): number | null {
  const value = problemExtension(error, 'current_version');
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * `current_cart` from a stale checkout (the patch guard only sends the version,
 * so the caller must refetch when this returns null).
 */
export function staleCartSnapshot(error: unknown): Cart | null {
  const parsed = cartSchema.safeParse(problemExtension(error, 'current_cart'));
  return parsed.success ? parsed.data : null;
}
