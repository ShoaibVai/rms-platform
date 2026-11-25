import { Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { branches, eq, guestSessions, orders, restaurantTables } from '@rms/db/drizzle';
import { AppConfig } from '../../config/app-config.service.js';
import { setActor, setTenant } from '../../platform/request-context.js';
import { forbidden, rateLimited, unauthorized } from '../../platform/problems.js';
import { RateLimitService } from '../../platform/rate-limit.service.js';
import { TenantService } from '../../platform/tenant.service.js';
import { PUBLIC_ROUTE } from '../decorators/public.decorator.js';
import { SURFACE_KEY } from '../decorators/surface.decorator.js';
import type { ApiSurface } from '../decorators/surface.decorator.js';
import { TokenService } from '../token.service.js';

function bearerToken(request: Request): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
  return token;
}

function clientIp(request: Request): string {
  return request.ip || request.socket.remoteAddress || 'unknown';
}

/**
 * Authentication entry point for every surface (AGENTS §5H).
 *
 * Verifies the credential, sets the tenant context from **verified claims only**, and
 * records the actor. Authorization (permissions) is a separate global guard.
 */
@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly tenant: TenantService,
    private readonly rateLimits: RateLimitService,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const controller = context.getClass();

    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [handler, controller]);
    if (isPublic) return true;

    const surface = this.reflector.getAllAndOverride<ApiSurface>(SURFACE_KEY, [
      handler,
      controller,
    ]);
    if (!surface) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(request);
    if (!token) throw unauthorized();

    switch (surface) {
      case 'guest':
        await this.authenticateGuest(token, request);
        return true;
      case 'staff':
      case 'admin':
        await this.authenticateStaff(token);
        return true;
      case 'internal':
        if (!this.tokens.verifyServiceToken(token)) {
          throw unauthorized('Invalid service token');
        }
        setActor({ kind: 'service', name: 'internal' });
        return true;
      default:
        return true;
    }
  }

  private async authenticateStaff(token: string): Promise<void> {
    const claims = await this.tokens.verifyStaffAccessToken(token);
    setTenant({ orgId: claims.org_id, branchIds: claims.branch_ids });
    setActor({
      kind: 'staff',
      staffId: claims.sub,
      orgId: claims.org_id,
      branchIds: claims.branch_ids,
      roleKeys: claims.role_keys,
    });
  }

  private async authenticateGuest(token: string, request: Request): Promise<void> {
    const claims = this.tokens.verifyGuestToken(token);

    // /g/* is 60 req/min/session (TEC-09); the counter runs before the DB read.
    const limit = await this.rateLimits.consume(
      `guest:${claims.sid}:${clientIp(request)}`,
      this.config.env.GUEST_RATE_LIMIT_PER_MIN,
      60,
    );
    if (!limit.allowed) throw rateLimited(limit.retryAfterSeconds);

    const tenant = { orgId: claims.oid, branchIds: [claims.bid] };
    const [session] = await this.tenant.drizzleTransactionFor(tenant, (tx) =>
      tx
        .select({
          id: guestSessions.id,
          branchId: guestSessions.branchId,
          tableId: guestSessions.tableId,
          token: guestSessions.token,
          branchActive: branches.isActive,
          tableStatus: restaurantTables.status,
          orderId: orders.id,
        })
        .from(guestSessions)
        .innerJoin(branches, eq(branches.id, guestSessions.branchId))
        .leftJoin(restaurantTables, eq(restaurantTables.id, guestSessions.tableId))
        .leftJoin(orders, eq(orders.guestSessionId, guestSessions.id))
        .where(eq(guestSessions.id, claims.sid))
        .limit(1),
    );

    if (!session || session.branchId !== claims.bid || !session.branchActive) {
      throw unauthorized('Guest session is no longer valid');
    }
    if (session.token !== this.tokens.hashToken(token)) {
      throw unauthorized('Guest session token does not match');
    }
    // CUS-01: a session dies when the table *returns* to `available` after the visit.
    // A fresh QR scan is allowed while the table is still available (browsing before
    // the first order), which is why the order count participates in the rule.
    const hadOrders = session.orderId !== null;
    if (hadOrders && session.tableStatus === 'available') {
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
  }
}
