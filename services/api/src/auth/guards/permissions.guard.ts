import { Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PermissionKey, RoleKey } from '@rms/shared-types';
import { currentRequestContext, setPermissions } from '../../platform/request-context.js';
import { forbidden, unauthorized } from '../../platform/problems.js';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator.js';
import { PUBLIC_ROUTE } from '../decorators/public.decorator.js';
import { SURFACE_KEY } from '../decorators/surface.decorator.js';
import type { ApiSurface } from '../decorators/surface.decorator.js';
import { RolesService } from '../roles.service.js';

const ADMIN_ROLES: readonly RoleKey[] = ['manager', 'admin', 'owner'];

/**
 * RBAC enforcement at the guard (TEC-09 layer 1; RLS is layer 2).
 *
 * Every staff/admin route must carry `@RequirePermissions(...)`; admin routes with no
 * explicit permission still require a manager-or-above role. Guest and service actors
 * cannot satisfy a staff permission, so they are denied by construction.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly roles: RolesService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const controller = context.getClass();

    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [handler, controller])) {
      return true;
    }

    const actor = currentRequestContext()?.actor;
    if (!actor) throw unauthorized();

    const required =
      this.reflector.getAllAndOverride<PermissionKey[]>(PERMISSIONS_KEY, [handler, controller]) ??
      [];
    const surface = this.reflector.getAllAndOverride<ApiSurface>(SURFACE_KEY, [
      handler,
      controller,
    ]);

    if (required.length === 0) {
      if (surface === 'admin' && actor.kind === 'staff') {
        if (!actor.roleKeys.some((role) => ADMIN_ROLES.includes(role))) {
          throw forbidden('Admin surface requires a manager or higher role');
        }
      }
      return true;
    }

    if (actor.kind !== 'staff') {
      throw forbidden('This action requires a staff role');
    }

    const permissions = await this.roles.permissionsFor(actor.orgId, actor.roleKeys);
    setPermissions(permissions);

    const missing = required.filter((permission) => !permissions.has(permission));
    if (missing.length > 0) {
      throw forbidden(`Missing permission: ${missing.join(', ')}`);
    }
    return true;
  }
}
