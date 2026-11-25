import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { TenantContext } from '@rms/db/drizzle';
import type { PermissionKey, RoleKey } from '@rms/shared-types';

/**
 * Per-request context (requestId, traceId, verified tenant claims, actor).
 *
 * The store object is created by the middleware and **mutated** by auth guards so
 * downstream code (logger, services, audit) sees verified claims only — never a
 * value taken from a request body or query string (ADR-004).
 */
export interface StaffActor {
  kind: 'staff';
  staffId: string;
  orgId: string;
  branchIds: string[];
  roleKeys: RoleKey[];
}

export interface GuestActor {
  kind: 'guest';
  guestSessionId: string;
  orgId: string;
  branchId: string;
  tableId: string | null;
}

export interface ServiceActor {
  kind: 'service';
  name: string;
}

export type Actor = StaffActor | GuestActor | ServiceActor;

export interface RequestContext {
  requestId: string;
  traceId: string;
  tenant: TenantContext | null;
  actor: Actor | null;
  permissions: Set<PermissionKey> | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

export function setTenant(tenant: TenantContext): void {
  const context = storage.getStore();
  if (context) context.tenant = tenant;
}

export function setActor(actor: Actor): void {
  const context = storage.getStore();
  if (context) context.actor = actor;
}

export function setPermissions(permissions: Iterable<PermissionKey>): void {
  const context = storage.getStore();
  if (context) context.permissions = new Set(permissions);
}

export function requireTenant(): TenantContext {
  const tenant = storage.getStore()?.tenant;
  if (!tenant) throw new Error('tenant context is not set for this request');
  return tenant;
}

export function newRequestContext(
  requestId: string = randomUUID(),
  traceId: string = randomUUID(),
): RequestContext {
  return { requestId, traceId, tenant: null, actor: null, permissions: null };
}
