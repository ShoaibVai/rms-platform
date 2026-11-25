import { WebSocketGateway } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import { and, eq, guestSessions, orders } from '@rms/db/drizzle';
import { rooms } from '@rms/shared-types';
import { TenantService } from '../platform/tenant.service.js';
import { TokenService } from '../auth/token.service.js';
import { BaseRealtimeGateway, handshakeToken } from './base-realtime.gateway.js';
import { RealtimeRegistry } from './realtime.registry.js';
import { ReplayService } from './replay.service.js';

const CORS = { origin: true, credentials: false };

@WebSocketGateway({ namespace: '/guest', cors: CORS })
export class GuestGateway extends BaseRealtimeGateway {
  protected readonly namespace = '/guest' as const;

  constructor(
    registry: RealtimeRegistry,
    replay: ReplayService,
    private readonly tokens: TokenService,
    private readonly tenant: TenantService,
  ) {
    super(registry, replay);
  }

  protected async authenticate(socket: Socket): Promise<void> {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');

    const claims = this.tokens.verifyGuestToken(token);
    const tenant = { orgId: claims.oid, branchIds: [claims.bid] };

    const [session] = await this.tenant.drizzleTransactionFor(tenant, (tx) =>
      tx
        .select({
          id: guestSessions.id,
          token: guestSessions.token,
          branchId: guestSessions.branchId,
        })
        .from(guestSessions)
        .where(eq(guestSessions.id, claims.sid))
        .limit(1),
    );

    if (
      !session ||
      session.branchId !== claims.bid ||
      session.token !== this.tokens.hashToken(token)
    ) {
      throw new Error('invalid guest session');
    }

    this.setBranches(socket, [claims.bid]);
    await this.join(socket, rooms.guestMenu(claims.bid));
    if (claims.tid) await this.join(socket, rooms.guestTable(claims.tid));

    // An order room is joined only after proving the session owns that order.
    const auth = socket.handshake.auth as { order_id?: unknown };
    if (typeof auth.order_id === 'string') {
      const orderId = auth.order_id;
      const [order] = await this.tenant.drizzleTransactionFor(tenant, (tx) =>
        tx
          .select({ id: orders.id })
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.guestSessionId, claims.sid)))
          .limit(1),
      );
      if (order) await this.join(socket, rooms.guestOrder(order.id));
    }
  }
}

@WebSocketGateway({ namespace: '/staff', cors: CORS })
export class StaffGateway extends BaseRealtimeGateway {
  protected readonly namespace = '/staff' as const;

  constructor(
    registry: RealtimeRegistry,
    replay: ReplayService,
    private readonly tokens: TokenService,
  ) {
    super(registry, replay);
  }

  protected async authenticate(socket: Socket): Promise<void> {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');
    const claims = await this.tokens.verifyStaffAccessToken(token);

    this.setBranches(socket, claims.branch_ids);
    for (const branchId of claims.branch_ids) {
      await this.join(
        socket,
        rooms.staffBranch(branchId),
        rooms.staffHelp(branchId),
        rooms.staffApprovals(branchId),
      );
    }
  }
}

@WebSocketGateway({ namespace: '/kds', cors: CORS })
export class KdsGateway extends BaseRealtimeGateway {
  protected readonly namespace = '/kds' as const;

  constructor(
    registry: RealtimeRegistry,
    replay: ReplayService,
    private readonly tokens: TokenService,
  ) {
    super(registry, replay);
  }

  protected async authenticate(socket: Socket): Promise<void> {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');
    const claims = await this.tokens.verifyStaffAccessToken(token);

    const allowed = ['chef', 'expo', 'manager', 'admin', 'owner'];
    if (!claims.role_keys.some((role) => allowed.includes(role))) {
      throw new Error('role cannot open the kitchen display');
    }

    this.setBranches(socket, claims.branch_ids);
    const auth = socket.handshake.auth as { station?: unknown };
    const station = typeof auth.station === 'string' ? auth.station : null;

    for (const branchId of claims.branch_ids) {
      await this.join(socket, rooms.kdsBranch(branchId));
      if (station) await this.join(socket, rooms.kdsStation(branchId, station));
    }
  }
}

@WebSocketGateway({ namespace: '/admin', cors: CORS })
export class AdminGateway extends BaseRealtimeGateway {
  protected readonly namespace = '/admin' as const;

  constructor(
    registry: RealtimeRegistry,
    replay: ReplayService,
    private readonly tokens: TokenService,
  ) {
    super(registry, replay);
  }

  protected async authenticate(socket: Socket): Promise<void> {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');
    const claims = await this.tokens.verifyStaffAccessToken(token);

    const allowed = ['manager', 'admin', 'owner'];
    if (!claims.role_keys.some((role) => allowed.includes(role))) {
      throw new Error('role cannot open the admin feed');
    }

    this.setBranches(socket, claims.branch_ids);
    for (const branchId of claims.branch_ids) {
      await this.join(socket, rooms.staffBranch(branchId));
    }
  }
}
