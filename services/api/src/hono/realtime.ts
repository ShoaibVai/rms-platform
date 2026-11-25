import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { Namespace, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { and, eq, guestSessions, orders } from '@rms/db/drizzle';
import { rooms } from '@rms/shared-types';
import type { HonoContainer } from './container.js';

const CORS = { origin: true, credentials: false };
const KDS_ROLES = ['chef', 'expo', 'manager', 'admin', 'owner'];
const ADMIN_ROLES = ['manager', 'admin', 'owner'];

function handshakeToken(socket: Socket): string | null {
  const auth = socket.handshake.auth as { token?: unknown };
  if (typeof auth.token === 'string' && auth.token.length > 0) return auth.token;
  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string') {
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() === 'bearer' && token) return token;
  }
  return null;
}

function branchesOf(socket: Socket): string[] {
  return (socket.data as { branches?: string[] }).branches ?? [];
}

/**
 * Socket.IO namespaces without Nest decorators (ADR-002). Mirrors the existing
 * gateways: authenticate the handshake, join only authorized rooms, then replay
 * missed events before live delivery. `events/` stays the only emitter.
 */
export function attachRealtime(container: HonoContainer, httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    path: '/socket.io',
    cors: CORS,
    transports: ['websocket', 'polling'],
  });
  io.adapter(createAdapter(container.redis.duplicate(), container.redis.duplicate()));

  const guard = (namespace: Namespace, authenticate: (socket: Socket) => Promise<void>): void => {
    container.realtime.register(namespace.name, namespace);
    namespace.on('connection', (socket) => {
      void (async () => {
        try {
          await authenticate(socket);
          await container.replay.replay(socket, branchesOf(socket));
        } catch {
          // A failed handshake is disconnected without leaking why (TEC-09).
          socket.disconnect(true);
        }
      })();
    });
  };

  guard(io.of('/guest'), async (socket) => {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');

    const claims = container.tokens.verifyGuestToken(token);
    const tenant = { orgId: claims.oid, branchIds: [claims.bid] };

    const [session] = await container.tenant.drizzleTransactionFor(tenant, (tx) =>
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
      session.token !== container.tokens.hashToken(token)
    ) {
      throw new Error('invalid guest session');
    }

    socket.data.branches = [claims.bid];
    await socket.join(rooms.guestMenu(claims.bid));
    if (claims.tid) await socket.join(rooms.guestTable(claims.tid));

    // An order room is joined only after proving the session owns that order.
    const auth = socket.handshake.auth as { order_id?: unknown };
    if (typeof auth.order_id === 'string') {
      const orderId = auth.order_id;
      const [order] = await container.tenant.drizzleTransactionFor(tenant, (tx) =>
        tx
          .select({ id: orders.id })
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.guestSessionId, claims.sid)))
          .limit(1),
      );
      if (order) await socket.join(rooms.guestOrder(order.id));
    }
  });

  guard(io.of('/staff'), async (socket) => {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');
    const claims = await container.tokens.verifyStaffAccessToken(token);

    socket.data.branches = claims.branch_ids;
    for (const branchId of claims.branch_ids) {
      await socket.join([
        rooms.staffBranch(branchId),
        rooms.staffHelp(branchId),
        rooms.staffApprovals(branchId),
      ]);
    }
  });

  guard(io.of('/kds'), async (socket) => {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');
    const claims = await container.tokens.verifyStaffAccessToken(token);

    if (!claims.role_keys.some((role) => KDS_ROLES.includes(role))) {
      throw new Error('role cannot open the kitchen display');
    }

    socket.data.branches = claims.branch_ids;
    const auth = socket.handshake.auth as { station?: unknown };
    const station = typeof auth.station === 'string' ? auth.station : null;

    for (const branchId of claims.branch_ids) {
      await socket.join(rooms.kdsBranch(branchId));
      if (station) await socket.join(rooms.kdsStation(branchId, station));
    }
  });

  guard(io.of('/admin'), async (socket) => {
    const token = handshakeToken(socket);
    if (!token) throw new Error('missing token');
    const claims = await container.tokens.verifyStaffAccessToken(token);

    if (!claims.role_keys.some((role) => ADMIN_ROLES.includes(role))) {
      throw new Error('role cannot open the admin feed');
    }

    socket.data.branches = claims.branch_ids;
    for (const branchId of claims.branch_ids) {
      await socket.join(rooms.staffBranch(branchId));
    }
  });

  return io;
}
