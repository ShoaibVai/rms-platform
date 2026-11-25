import type { PermissionKey } from '@rms/shared-types';

/**
 * The Hono route surface as data (ADR-010, TEC-09).
 *
 * Every route registered on `createHonoApp` has exactly one entry here and
 * `route-manifest.spec.ts` fails if the two drift. The security suite builds the
 * `(role, endpoint)` matrix from this table, so a new route cannot ship without
 * an explicit allow/deny expectation:
 *
 * - `surface` selects the credential (guest token, staff JWT, service token) and
 *   the default policy for that surface.
 * - `permission` narrows a staff/admin route to holders of that permission key.
 * - An `admin` route without `permission` requires a manager-or-above role, which
 *   mirrors the former `@Surface('admin')` guard (docs/security §3).
 */
export type RouteSurface = 'public' | 'guest' | 'staff' | 'admin' | 'internal' | 'webhook';

export type RouteMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface HonoRoutePolicy {
  readonly method: RouteMethod;
  /** Hono path pattern, e.g. `/a/branches/:id`. */
  readonly path: string;
  readonly surface: RouteSurface;
  readonly permission?: PermissionKey;
}

export const HONO_ROUTE_POLICIES: readonly HonoRoutePolicy[] = [
  // ---- public -------------------------------------------------------------
  { method: 'GET', path: '/health', surface: 'public' },
  { method: 'GET', path: '/metrics', surface: 'public' },
  { method: 'POST', path: '/g/session', surface: 'public' },
  { method: 'POST', path: '/s/auth/login', surface: 'public' },
  { method: 'POST', path: '/s/auth/refresh', surface: 'public' },
  { method: 'POST', path: '/webhooks/payments/stripe', surface: 'webhook' },
  { method: 'POST', path: '/webhooks/payments/razorpay', surface: 'webhook' },

  // ---- guest --------------------------------------------------------------
  { method: 'GET', path: '/g/menu', surface: 'guest' },
  { method: 'GET', path: '/g/menu/items/:id', surface: 'guest' },
  { method: 'GET', path: '/g/menu/suggestions', surface: 'guest' },
  { method: 'GET', path: '/g/branch-info', surface: 'guest' },
  { method: 'POST', path: '/g/orders', surface: 'guest' },
  { method: 'GET', path: '/g/orders/:id', surface: 'guest' },
  { method: 'POST', path: '/g/orders/:id/items', surface: 'guest' },
  { method: 'DELETE', path: '/g/orders/:id/items/:lineId', surface: 'guest' },
  { method: 'POST', path: '/g/human-help', surface: 'guest' },
  { method: 'GET', path: '/g/cart', surface: 'guest' },
  { method: 'POST', path: '/g/cart/items', surface: 'guest' },
  { method: 'PATCH', path: '/g/cart/items/:lineId', surface: 'guest' },
  { method: 'DELETE', path: '/g/cart/items/:lineId', surface: 'guest' },
  { method: 'POST', path: '/g/cart/filters', surface: 'guest' },
  { method: 'POST', path: '/g/cart/checkout', surface: 'guest' },
  { method: 'GET', path: '/g/agent/quick-replies', surface: 'guest' },
  { method: 'POST', path: '/g/agent/turns', surface: 'guest' },
  { method: 'POST', path: '/g/orders/:id/pay/init', surface: 'guest' },
  { method: 'POST', path: '/g/orders/:id/pay/split', surface: 'guest' },
  { method: 'POST', path: '/g/orders/:id/pay/cash-claim', surface: 'guest' },
  { method: 'GET', path: '/g/orders/:id/pay/options', surface: 'guest' },
  { method: 'POST', path: '/g/orders/:id/pay/qr-claim', surface: 'guest' },
  { method: 'POST', path: '/g/orders/:id/tip', surface: 'guest' },
  { method: 'GET', path: '/g/orders/:id/receipt', surface: 'guest' },
  { method: 'POST', path: '/g/orders/:id/review', surface: 'guest' },

  // ---- staff --------------------------------------------------------------
  { method: 'POST', path: '/s/auth/logout', surface: 'staff' },
  { method: 'GET', path: '/s/me', surface: 'staff' },
  { method: 'POST', path: '/s/timeclock', surface: 'staff', permission: 'orders.create' },
  { method: 'GET', path: '/s/timeclock', surface: 'staff', permission: 'orders.create' },
  { method: 'POST', path: '/s/orders', surface: 'staff', permission: 'orders.create' },
  { method: 'POST', path: '/s/orders/:id/fire', surface: 'staff', permission: 'orders.fire' },
  {
    method: 'POST',
    path: '/s/orders/:id/lines/:lineId/void',
    surface: 'staff',
    permission: 'orders.create',
  },
  {
    method: 'POST',
    path: '/s/orders/:id/lines/:lineId/comp',
    surface: 'staff',
    permission: 'orders.create',
  },
  { method: 'GET', path: '/s/approvals', surface: 'staff', permission: 'approvals.decide' },
  {
    method: 'POST',
    path: '/s/approvals/:id/decide',
    surface: 'staff',
    permission: 'approvals.decide',
  },
  {
    method: 'POST',
    path: '/s/orders/:id/cash-collected',
    surface: 'staff',
    permission: 'orders.fire',
  },
  { method: 'GET', path: '/s/payments/pending', surface: 'staff', permission: 'orders.fire' },
  {
    method: 'POST',
    path: '/s/payments/:paymentId/decide',
    surface: 'staff',
    permission: 'orders.fire',
  },
  { method: 'GET', path: '/s/kds/tickets', surface: 'staff', permission: 'kds.bump' },
  {
    method: 'POST',
    path: '/s/kds/lines/:lineId/bump',
    surface: 'staff',
    permission: 'kds.bump',
  },
  {
    method: 'POST',
    path: '/s/kds/tickets/:orderId/recall',
    surface: 'staff',
    permission: 'kds.bump',
  },
  {
    method: 'POST',
    path: '/s/kds/tickets/:orderId/reprint',
    surface: 'staff',
    permission: 'kds.bump',
  },
  { method: 'GET', path: '/s/floor', surface: 'staff' },
  { method: 'PATCH', path: '/s/tables/:id', surface: 'staff', permission: 'floor.edit' },
  { method: 'GET', path: '/s/shifts/current', surface: 'staff' },
  { method: 'POST', path: '/s/shifts/:id/close', surface: 'staff' },

  // ---- admin --------------------------------------------------------------
  {
    method: 'GET',
    path: '/a/branches/:id/payment-methods',
    surface: 'admin',
    permission: 'menu.overrides',
  },
  {
    method: 'PUT',
    path: '/a/branches/:id/payment-methods',
    surface: 'admin',
    permission: 'menu.overrides',
  },
  { method: 'PUT', path: '/a/branches/:id/floor', surface: 'admin', permission: 'floor.edit' },
  { method: 'GET', path: '/a/branches/:id/print-jobs', surface: 'admin', permission: 'kds.bump' },
  { method: 'GET', path: '/a/branches', surface: 'admin' },
  { method: 'POST', path: '/a/branches', surface: 'admin', permission: 'branches.manage' },
  { method: 'PATCH', path: '/a/branches/:id', surface: 'admin', permission: 'branches.manage' },
  {
    method: 'GET',
    path: '/a/branches/:id/qr-sheet',
    surface: 'admin',
    permission: 'menu.publish',
  },
  { method: 'GET', path: '/a/branches/:id/switch', surface: 'admin' },
  { method: 'GET', path: '/a/menu/items', surface: 'admin', permission: 'menu.publish' },
  { method: 'POST', path: '/a/menu/items', surface: 'admin', permission: 'menu.publish' },
  { method: 'PATCH', path: '/a/menu/items/:id', surface: 'admin', permission: 'menu.publish' },
  { method: 'POST', path: '/a/menu/publish', surface: 'admin', permission: 'menu.publish' },
  {
    method: 'PUT',
    path: '/a/branches/:id/overrides/:itemId',
    surface: 'admin',
    permission: 'menu.overrides',
  },
  { method: 'GET', path: '/a/branches/:id/menu', surface: 'admin', permission: 'orders.create' },
  {
    method: 'GET',
    path: '/a/branches/:id/menu/items/:itemId',
    surface: 'admin',
    permission: 'orders.create',
  },
  { method: 'GET', path: '/a/settings', surface: 'admin', permission: 'reports.view.branch' },
  { method: 'PUT', path: '/a/settings/:key', surface: 'admin', permission: 'rbac.manage' },
  { method: 'GET', path: '/a/rbac/roles', surface: 'admin', permission: 'reports.view.branch' },
  {
    method: 'PUT',
    path: '/a/rbac/roles/:roleId/permissions',
    surface: 'admin',
    permission: 'rbac.manage',
  },
  { method: 'GET', path: '/a/integrations', surface: 'admin', permission: 'reports.view.branch' },
  {
    method: 'GET',
    path: '/a/branches/:id/inventory',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/inventory/movements',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'POST',
    path: '/a/branches/:id/inventory/adjust',
    surface: 'admin',
    permission: 'inventory.adjust',
  },
  {
    method: 'POST',
    path: '/a/branches/:id/inventory/waste',
    surface: 'admin',
    permission: 'inventory.waste',
  },
  { method: 'GET', path: '/a/recipes', surface: 'admin', permission: 'menu.publish' },
  {
    method: 'GET',
    path: '/a/recipes/ingredients',
    surface: 'admin',
    permission: 'menu.publish',
  },
  { method: 'PUT', path: '/a/recipes/:itemId', surface: 'admin', permission: 'menu.publish' },
  { method: 'GET', path: '/a/suppliers', surface: 'admin', permission: 'reports.view.branch' },
  { method: 'POST', path: '/a/suppliers', surface: 'admin', permission: 'inventory.adjust' },
  {
    method: 'GET',
    path: '/a/branches/:id/purchase-orders',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'POST',
    path: '/a/branches/:id/purchase-orders',
    surface: 'admin',
    permission: 'inventory.adjust',
  },
  {
    method: 'POST',
    path: '/a/branches/:id/purchase-orders/:poId/receive',
    surface: 'admin',
    permission: 'inventory.adjust',
  },
  { method: 'GET', path: '/a/guests', surface: 'admin', permission: 'reports.view.branch' },
  { method: 'GET', path: '/a/guests/:id', surface: 'admin', permission: 'reports.view.branch' },
  { method: 'PATCH', path: '/a/guests/:id', surface: 'admin', permission: 'approvals.decide' },
  {
    method: 'POST',
    path: '/a/guests/:id/loyalty',
    surface: 'admin',
    permission: 'approvals.decide',
  },
  {
    method: 'POST',
    path: '/a/guests/:id/export',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'POST',
    path: '/a/guests/:id/delete',
    surface: 'admin',
    permission: 'approvals.decide',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/reservations',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'POST',
    path: '/a/branches/:id/reservations',
    surface: 'admin',
    permission: 'reservations.edit',
  },
  {
    method: 'PATCH',
    path: '/a/branches/:id/reservations/:reservationId',
    surface: 'admin',
    permission: 'reservations.edit',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/reports/sales',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/reports/voice-funnel',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/reports/insights',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/reviews',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'PATCH',
    path: '/a/branches/:id/reviews/:reviewId',
    surface: 'admin',
    permission: 'approvals.decide',
  },
  { method: 'GET', path: '/a/staff', surface: 'admin', permission: 'reports.view.branch' },
  { method: 'POST', path: '/a/staff', surface: 'admin', permission: 'rbac.manage' },
  {
    method: 'GET',
    path: '/a/branches/:id/schedule',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'PUT',
    path: '/a/branches/:id/schedule',
    surface: 'admin',
    permission: 'floor.edit',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/timeclock',
    surface: 'admin',
    permission: 'reports.view.branch',
  },
  {
    method: 'GET',
    path: '/a/branches/:id/payroll/preview',
    surface: 'admin',
    permission: 'payroll.run',
  },

  // ---- internal (voice gateway / cart bridge) -----------------------------
  { method: 'GET', path: '/i/cart', surface: 'internal' },
  { method: 'GET', path: '/i/cart/session', surface: 'internal' },
  { method: 'POST', path: '/i/cart/items', surface: 'internal' },
  { method: 'PATCH', path: '/i/cart/items/:lineId', surface: 'internal' },
  { method: 'DELETE', path: '/i/cart/items/:lineId', surface: 'internal' },
  { method: 'POST', path: '/i/cart/filters', surface: 'internal' },
  { method: 'GET', path: '/i/menu/search', surface: 'internal' },
  { method: 'GET', path: '/i/menu/suggestions', surface: 'internal' },
  { method: 'GET', path: '/i/menu/items/:id', surface: 'internal' },
  { method: 'POST', path: '/i/human-help', surface: 'internal' },
  { method: 'POST', path: '/i/cart/checkout', surface: 'internal' },
  { method: 'POST', path: '/i/voice/sessions', surface: 'internal' },
  { method: 'GET', path: '/i/voice/sessions/:id/menu-context', surface: 'internal' },
  { method: 'POST', path: '/i/voice/sessions/:id/turns', surface: 'internal' },
  { method: 'POST', path: '/i/voice/sessions/:id/events', surface: 'internal' },
  { method: 'POST', path: '/i/voice/sessions/:id/end', surface: 'internal' },
];

export function routeKey(route: Pick<HonoRoutePolicy, 'method' | 'path'>): string {
  return `${route.method} ${route.path}`;
}
