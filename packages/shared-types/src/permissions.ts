/**
 * RBAC permission keys and default role matrix.
 * Mirrors docs/security/01-security-rbac-pci.md §3 and the settings matrix (UI-32).
 *
 * Roles are org-configurable; the matrix below is the seed/default.
 */
import { z } from 'zod';

export const PERMISSION_KEYS = [
  'orders.create',
  'orders.fire',
  'orders.void.own',
  'orders.void',
  'approvals.decide',
  'kds.bump',
  'menu.publish',
  'menu.overrides',
  'inventory.adjust',
  'inventory.waste',
  'floor.edit',
  'reservations.edit',
  'reports.view.branch',
  'reports.view.org',
  'payroll.run',
  'rbac.manage',
  'branches.manage',
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];
export const permissionKeySchema = z.enum(PERMISSION_KEYS);

export const ROLES = ['waiter', 'chef', 'expo', 'manager', 'admin', 'owner'] as const;
export type RoleKey = (typeof ROLES)[number];
export const roleKeySchema = z.enum(ROLES);

/**
 * Roles that may reach the admin surface when a route declares no explicit
 * permission (TEC-09 layer 1). Routes with a permission are gated by that
 * permission alone, matching the former `PermissionsGuard` semantics.
 */
export const ADMIN_ROLES: readonly RoleKey[] = ['manager', 'admin', 'owner'];

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, readonly PermissionKey[]> = {
  waiter: ['orders.create', 'orders.fire', 'orders.void.own'],
  chef: ['kds.bump', 'menu.publish', 'menu.overrides'],
  expo: ['kds.bump'],
  manager: [
    'orders.create',
    'orders.fire',
    'orders.void.own',
    'orders.void',
    'approvals.decide',
    'kds.bump',
    'menu.publish',
    'menu.overrides',
    'inventory.adjust',
    'inventory.waste',
    'floor.edit',
    'reservations.edit',
    'reports.view.branch',
  ],
  admin: [
    'orders.create',
    'orders.fire',
    'orders.void.own',
    'orders.void',
    'approvals.decide',
    'menu.publish',
    'menu.overrides',
    'inventory.adjust',
    'inventory.waste',
    'floor.edit',
    'reservations.edit',
    'reports.view.branch',
    'reports.view.org',
    'payroll.run',
    'rbac.manage',
    'branches.manage',
  ],
  owner: [
    'reports.view.branch',
    'reports.view.org',
    'payroll.run',
    'rbac.manage',
    'branches.manage',
  ],
};

export function roleHasPermission(role: RoleKey, permission: PermissionKey): boolean {
  return DEFAULT_ROLE_PERMISSIONS[role].includes(permission);
}

export const ROLE_PERMISSION_MATRIX = ROLES.map((role) => ({
  role,
  permissions: DEFAULT_ROLE_PERMISSIONS[role],
}));
