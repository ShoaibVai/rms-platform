import type { ApiClient } from './api.js';
import type { RmsClient, RpcRequest, RpcResponse } from './rpc.js';

/**
 * Typed staff-order client (ADR-015 §3, Stage 5 staff alignment).
 *
 * Staff ordering deliberately stays on `/s/orders` (server-authoritative pricing,
 * staff actor, immediate fire); it is not the guest durable cart. The request and
 * response types still derive from `AppType`, so a contract change breaks here at
 * compile time rather than at runtime.
 */

type StaffOrders = RmsClient['s']['orders'];

export type StaffCreateOrderBody = RpcRequest<StaffOrders['$post']>['json'];
export type StaffCreateOrderResponse = RpcResponse<StaffOrders['$post'], 201>;
export type StaffFireOrderResponse = RpcResponse<StaffOrders[':id']['fire']['$post'], 200>;

export interface StaffOrderClient {
  create(body: StaffCreateOrderBody, idempotencyKey?: string): Promise<StaffCreateOrderResponse>;
  fire(orderId: string, idempotencyKey?: string): Promise<StaffFireOrderResponse>;
}

export function createStaffOrderClient(api: ApiClient): StaffOrderClient {
  return {
    create: (body, idempotencyKey) =>
      api.post<StaffCreateOrderResponse>(
        '/s/orders',
        body,
        idempotencyKey ? { idempotencyKey } : undefined,
      ),
    fire: (orderId, idempotencyKey) =>
      api.post<StaffFireOrderResponse>(
        `/s/orders/${encodeURIComponent(orderId)}/fire`,
        undefined,
        idempotencyKey ? { idempotencyKey } : undefined,
      ),
  };
}
