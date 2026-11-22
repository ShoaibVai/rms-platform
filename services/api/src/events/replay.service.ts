import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { REALTIME_EVENT, STATE_RESYNC } from '@rms/shared-types';
import type { EventType, RealtimeEnvelope } from '@rms/shared-types';
import type { Socket } from 'socket.io';
import { PRISMA } from '../config/tokens.js';
import { targetsForEvent } from './event-routing.js';

const REPLAY_LIMIT = 500;

/**
 * Offline replay (ADR-006): a reconnecting client presents `last_event_id`; the
 * server re-sends the events for the rooms that socket joined, in id order, then
 * resumes live. Beyond the window the client must take a snapshot.
 */
@Injectable()
export class ReplayService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async replay(socket: Socket, branches: string[]): Promise<void> {
    const auth = socket.handshake.auth as { last_event_id?: unknown };
    const lastEventId = Number(auth.last_event_id);
    if (!Number.isInteger(lastEventId) || lastEventId < 0) return;

    const rows = await this.prisma.outboxEvent.findMany({
      where: {
        publishedAt: { not: null },
        id: { gt: BigInt(lastEventId) },
        OR: [{ branchId: { in: branches } }, { branchId: null }],
      },
      orderBy: { id: 'asc' },
      take: REPLAY_LIMIT + 1,
    });

    if (rows.length > REPLAY_LIMIT) {
      socket.emit(REALTIME_EVENT, {
        type: STATE_RESYNC,
        reason: 'lagging',
        last_event_id: lastEventId,
      });
      return;
    }

    for (const row of rows) {
      const targets = targetsForEvent(row.eventType as EventType, row.branchId, row.payload).filter(
        (target) => target.namespace === socket.nsp.name && socket.rooms.has(target.room),
      );

      if (targets.length === 0) continue;

      const envelope: RealtimeEnvelope = {
        id: Number(row.id),
        type: row.eventType as EventType,
        branch_id: row.branchId,
        occurred_at: row.occurredAt.toISOString(),
        payload: row.payload,
      };
      socket.emit(REALTIME_EVENT, envelope);
    }
  }
}
