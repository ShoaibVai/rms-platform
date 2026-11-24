import type { MiddlewareHandler } from 'hono';
import type { PermissionKey } from '@rms/shared-types';
import {
  currentRequestContext,
  setActor,
  setPermissions,
  setTenant,
} from '../platform/request-context.js';
import { forbidden, rateLimited, unauthorized } from '../platform/problems.js';
import type { HonoContainer } from './container.js';

function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

function clientIp(header: string | undefined): string {
  return header?.split(',')[0]?.trim() ?? 'unknown';
}

/**
 * Guest authentication for the Hono slice. Mirrors the Nest guard exactly:
 * verified claims only, hashed-token check, table invalidation and the
 * 60 req/min/session limit (TEC-09/ADR-004).
 */
export function guestAuth(container: HonoContainer): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.path === '/g/session') return next();

    const token = bearerToken(c.req.header('authorization'));
    if (!token) throw unauthorized();

    const claims = container.tokens.verifyGuestToken(token);
    const limit = await container.rateLimits.consume(
      `guest:${claims.sid}:${clientIp(c.req.header('x-forwarded-for'))}`,
      container.config.env.GUEST_RATE_LIMIT_PER_MIN,
      60,
    );
    if (!limit.allowed) throw rateLimited(limit.retryAfterSeconds);

    const tenant = { orgId: claims.oid, branchIds: [claims.bid] };
    const session = await container.tenant.transactionFor(tenant, (tx) =>
      tx.guestSession.findUnique({
        where: { id: claims.sid },
        select: {
          id: true,
          branchId: true,
          tableId: true,
          token: true,
          branch: { select: { isActive: true } },
          table: { select: { status: true } },
          orders: { select: { id: true }, take: 1 },
        },
      }),
    );

    if (!session || session.branchId !== claims.bid || !session.branch.isActive) {
      throw unauthorized('Guest session is no longer valid');
    }
    if (session.token !== container.tokens.hashToken(token)) {
      throw unauthorized('Guest session token does not match');
    }
    if (session.orders.length > 0 && session.table?.status === 'available') {
      throw unauthorized('Guest session ended: table is available');
    }
    if (session.tableId !== claims.tid) {
      throw forbidden('Guest session table scope mismatch');
    }

    setTenant(tenant);
    setActor({
      kind: 'guest',
      guestSessionId: session.id,
      orgId: claims.oid,
      branchId: claims.bid,
      tableId: claims.tid,
    });
    await next();
  };
}

/** Staff/admin authentication: RS256 JWT, verified claims only. */
export function staffAuth(container: HonoContainer): MiddlewareHandler {
  return async (c, next) => {
    const token = bearerToken(c.req.header('authorization'));
    if (!token) throw unauthorized();
    const claims = await container.tokens.verifyStaffAccessToken(token);
    setTenant({ orgId: claims.org_id, branchIds: claims.branch_ids });
    setActor({
      kind: 'staff',
      staffId: claims.sub,
      orgId: claims.org_id,
      branchIds: claims.branch_ids,
      roleKeys: claims.role_keys,
    });
    await next();
  };
}

/** RBAC at the route, before the Drizzle/Prisma query and RLS. */
export function requirePermission(
  container: HonoContainer,
  permission: PermissionKey,
): MiddlewareHandler {
  return async (_c, next) => {
    const actor = currentRequestContext()?.actor;
    if (!actor) throw unauthorized();
    if (actor.kind !== 'staff') throw forbidden('This action requires a staff role');
    const permissions = await container.roles.permissionsFor(actor.orgId, actor.roleKeys);
    setPermissions(permissions);
    if (!permissions.has(permission)) throw forbidden(`Missing permission: ${permission}`);
    await next();
  };
}

/** Admin routes without an explicit permission still require manager or above. */
export function requireManager(container: HonoContainer): MiddlewareHandler {
  return async (_c, next) => {
    const actor = currentRequestContext()?.actor;
    if (!actor) throw unauthorized();
    if (actor.kind !== 'staff') throw forbidden('This action requires a staff role');
    const adminRoles = ['manager', 'admin', 'owner'];
    if (!actor.roleKeys.some((role) => adminRoles.includes(role))) {
      throw forbidden('Admin surface requires a manager or higher role');
    }
    const permissions = await container.roles.permissionsFor(actor.orgId, actor.roleKeys);
    setPermissions(permissions);
    await next();
  };
}

/** Internal `/i` surface: service token only. */
export function serviceAuth(container: HonoContainer): MiddlewareHandler {
  return async (c, next) => {
    const token = bearerToken(c.req.header('authorization'));
    if (!token || !container.tokens.verifyServiceToken(token)) {
      throw unauthorized('Invalid service token');
    }
    setActor({ kind: 'service', name: 'internal' });
    await next();
  };
}
