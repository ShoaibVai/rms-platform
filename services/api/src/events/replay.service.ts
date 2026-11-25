import { Inject, Injectable } from '@nestjs/common';
import { and, asc, gt, inArray, isNull, or, sql } from '@rms/db/drizzle';
import { outboxEvents } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';
import { REALTIME_EVENT, STATE_RESYNC } from '@rms/shared-types';
import type { EventType, RealtimeEnvelope } from '@rms/shared-types';
import type { Socket } from 'socket.io';
import { DATABASE } from '../config/tokens.js';
import { targetsForEvent } from './event-routing.js';

const REPLAY_LIMIT = 500;

/**
 * Offline replay (ADR-006): a reconnecting client presents `last_event_id`; the
 * server re-sends the events for the rooms that socket joined, in id order, then
 * resumes live. Beyond the window the client must take a snapshot.
 *
 * `outbox_events` has no RLS policy (service-owned), so the replay reads with the
 * plain Drizzle client (ADR-011); room filtering happens below and in the gateway.
 */
@Injectable()
export class ReplayService {
  constructor(@Inject(DATABASE) private readonly db: DatabaseClient) {}

  async replay(socket: Socket, branches: string[]): Promise<void> {
    const auth = socket.handshake.auth as { last_event_id?: unknown };
    const lastEventId = Number(auth.last_event_id);
    if (!Number.isInteger(lastEventId) || lastEventId < 0) return;

    // An empty branch list still replays org-wide (branch_id IS NULL) events.
    const branchScope =
      branches.length > 0
        ? or(inArray(outboxEvents.branchId, branches), isNull(outboxEvents.branchId))
        : isNull(outboxEvents.branchId);

    const rows = await this.db
      .select()
      .from(outboxEvents)
      .where(
        and(
          sql`${outboxEvents.publishedAt} is not null`,
          gt(outboxEvents.id, lastEventId),
          branchScope,
        ),
      )
      .orderBy(asc(outboxEvents.id))
      .limit(REPLAY_LIMIT + 1);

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
