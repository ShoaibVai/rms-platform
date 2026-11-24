import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { Reflector } from '@nestjs/core';
// Nest's route metadata keys are stable strings; importing the internal subpath is brittle.
const PATH_METADATA = 'path';
import type { ExecutionContext } from '@nestjs/common';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  ROLES,
  type PermissionKey,
  type RoleKey,
} from '../../../../packages/shared-types/src/index.js';
import { PERMISSIONS_KEY } from './decorators/permissions.decorator.js';
import { PUBLIC_ROUTE } from './decorators/public.decorator.js';
import { SURFACE_KEY } from './decorators/surface.decorator.js';
import type { ApiSurface } from './decorators/surface.decorator.js';
import { PermissionsGuard } from './guards/permissions.guard.js';
import { ProblemException } from '../platform/problems.js';
import type { RolesService } from './roles.service.js';
import { newRequestContext, runWithRequestContext } from '../platform/request-context.js';
import { AuthController } from './auth.controller.js';
import { BranchSwitchController } from './branch-switch.controller.js';
import { AdminMenuController, MenuController } from '../menu/menu.controller.js';
import { QrController } from '../qr/qr.controller.js';
import { OrderingController, StaffOrderingController } from '../ordering/ordering.controller.js';
import { KdsController } from '../kds/kds.controller.js';
import { AdminFloorController, FloorController } from '../floor/floor.controller.js';
import {
  AdminPaymentsController,
  PaymentsController,
  StaffPaymentsController,
} from '../payments/payments.controller.js';
import { PaymentWebhooksController } from '../payments/webhooks.controller.js';
import { InternalController } from '../internal/internal.controller.js';
import { TenancyController } from '../tenancy/tenancy.controller.js';
import { InventoryController } from '../inventory/inventory.controller.js';
import { ReservationsController } from '../reservations/reservations.controller.js';
import { ReportsController } from '../reports/reports.controller.js';
import { CrmController } from '../crm/crm.controller.js';
import { SettingsController, GuestSettingsController } from '../settings/settings.controller.js';
import { GuestReviewsController, ReviewsController } from '../reviews/reviews.controller.js';
import { RecipesController } from '../recipes/recipes.controller.js';
import { ProcurementController } from '../procurement/procurement.controller.js';
import { StaffTimeclockController, StaffingController } from '../staffing/staffing.controller.js';

const CONTROLLERS = [
  AuthController,
  BranchSwitchController,
  MenuController,
  AdminMenuController,
  QrController,
  OrderingController,
  StaffOrderingController,
  KdsController,
  FloorController,
  AdminFloorController,
  PaymentsController,
  StaffPaymentsController,
  AdminPaymentsController,
  PaymentWebhooksController,
  InternalController,
  TenancyController,
  InventoryController,
  ReservationsController,
  ReportsController,
  CrmController,
  SettingsController,
  GuestSettingsController,
  GuestReviewsController,
  ReviewsController,
  RecipesController,
  ProcurementController,
  StaffingController,
  StaffTimeclockController,
] as const;

interface RouteInfo {
  controller: string;
  handler: string;
  surface: ApiSurface | undefined;
  permissions: PermissionKey[];
  isPublic: boolean;
}

function collectRoutes(): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const controller of CONTROLLERS) {
    const proto = controller.prototype as unknown as Record<string, unknown>;
    const classSurface = Reflect.getMetadata(SURFACE_KEY, controller) as ApiSurface | undefined;

    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const handler = proto[name];
      if (typeof handler !== 'function') continue;
      if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;

      routes.push({
        controller: controller.name,
        handler: name,
        surface:
          (Reflect.getMetadata(SURFACE_KEY, handler) as ApiSurface | undefined) ?? classSurface,
        permissions:
          (Reflect.getMetadata(PERMISSIONS_KEY, handler) as PermissionKey[] | undefined) ?? [],
        isPublic: Boolean(Reflect.getMetadata(PUBLIC_ROUTE, handler)),
      });
    }
  }
  return routes;
}

const ROUTES = collectRoutes();
const REFLECTOR = new Reflector();
const ROLES_STUB = {
  permissionsFor: async (_orgId: string, roleKeys: readonly RoleKey[]) =>
    new Set<PermissionKey>(roleKeys.flatMap((role) => DEFAULT_ROLE_PERMISSIONS[role])),
} as unknown as RolesService;

function contextFor(controller: unknown, handler: unknown): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => controller,
    getArgs: () => [],
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => ({}), getResponse: () => ({}) }),
  } as unknown as ExecutionContext;
}

async function decision(route: RouteInfo, actor: unknown): Promise<boolean> {
  const ctx = newRequestContext();
  ctx.actor = actor as never;

  const controller = CONTROLLERS.find((candidate) => candidate.name === route.controller);
  const handler = (controller?.prototype as unknown as Record<string, unknown>)[route.handler];
  const guard = new PermissionsGuard(REFLECTOR, ROLES_STUB);

  try {
    return await runWithRequestContext(ctx, () =>
      guard.canActivate(contextFor(controller, handler)),
    );
  } catch (error) {
    if (error instanceof ProblemException) return false;
    throw error;
  }
}

const STAFF_ACTOR = (role: RoleKey) => ({
  kind: 'staff' as const,
  staffId: '00000000-0000-4000-8000-000000000204',
  orgId: '00000000-0000-4000-8000-000000000001',
  branchIds: ['00000000-0000-4000-8000-000000000011'],
  roleKeys: [role],
});

describe('RBAC matrix — every annotated route × every role (TEC-09, OPS-06)', () => {
  it('annotates every route with a surface and only known permission keys', () => {
    expect(ROUTES.length).toBeGreaterThan(20);
    for (const route of ROUTES) {
      if (!route.isPublic) {
        expect(route.surface, `${route.controller}.${route.handler} has no @Surface`).toBeDefined();
      }
      for (const permission of route.permissions) {
        expect(PERMISSION_KEYS).toContain(permission);
      }
    }
  });

  it('covers all four surfaces', () => {
    const surfaces = new Set(ROUTES.map((route) => route.surface).filter(Boolean));
    expect(surfaces).toEqual(new Set(['guest', 'staff', 'admin', 'internal']));
  });

  it('allows public routes without an actor', async () => {
    for (const route of ROUTES.filter((candidate) => candidate.isPublic)) {
      expect(await decision(route, null), `${route.controller}.${route.handler}`).toBe(true);
    }
  });

  it('evaluates every staff/admin route against all six roles', async () => {
    const staffRoutes = ROUTES.filter(
      (route) => !route.isPublic && (route.surface === 'staff' || route.surface === 'admin'),
    );
    expect(staffRoutes.length).toBeGreaterThan(10);

    for (const route of staffRoutes) {
      for (const role of ROLES) {
        const expected =
          route.permissions.length > 0
            ? route.permissions.every((permission) =>
                DEFAULT_ROLE_PERMISSIONS[role].includes(permission),
              )
            : route.surface === 'admin'
              ? ['manager', 'admin', 'owner'].includes(role)
              : true;

        const actual = await decision(route, STAFF_ACTOR(role));
        expect(
          actual,
          `${route.controller}.${route.handler} for ${role} (perms: ${route.permissions.join(',') || 'none'})`,
        ).toBe(expected);
      }
    }
  });

  it('denies guest and service actors wherever a staff permission is required', async () => {
    const protectedRoutes = ROUTES.filter(
      (route) => route.permissions.length > 0 && !route.isPublic,
    );
    expect(protectedRoutes.length).toBeGreaterThan(5);

    const guest = {
      kind: 'guest' as const,
      guestSessionId: '00000000-0000-4000-8000-000000000501',
      orgId: '00000000-0000-4000-8000-000000000001',
      branchId: '00000000-0000-4000-8000-000000000011',
      tableId: null,
    };
    const service = { kind: 'service' as const, name: 'internal' };

    for (const route of protectedRoutes) {
      expect(await decision(route, guest), route.handler).toBe(false);
      expect(await decision(route, service), route.handler).toBe(false);
    }
  });

  it('denies an unauthenticated caller on every non-public route', async () => {
    for (const route of ROUTES.filter((candidate) => !candidate.isPublic)) {
      expect(await decision(route, null), route.handler).toBe(false);
    }
  });
});
