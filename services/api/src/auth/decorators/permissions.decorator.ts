import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '@rms/shared-types';

export const PERMISSIONS_KEY = 'rms:permissions';

/**
 * Declares the RBAC permissions a route requires: all listed keys must be held.
 * Enforced by `PermissionsGuard` (AGENTS §5H) — and again by RLS at the data layer.
 */
export const RequirePermissions = (...permissions: PermissionKey[]): MethodDecorator =>
  SetMetadata(PERMISSIONS_KEY, permissions);
