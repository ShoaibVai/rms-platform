import { createParamDecorator } from '@nestjs/common';
import type { PermissionKey } from '@rms/shared-types';
import { currentRequestContext } from '../../platform/request-context.js';

/**
 * Permissions resolved by `PermissionsGuard` for the current actor.
 * Empty when the route declared no permission requirement.
 */
export const CurrentPermissions = createParamDecorator(
  (): Set<PermissionKey> => currentRequestContext()?.permissions ?? new Set<PermissionKey>(),
);
