import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, guests, lt, reservations, restaurantTables } from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { badRequest, conflict, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import type { CreateReservationDto, UpdateReservationDto } from './dto/reservation.dto.js';

const STATUSES = ['pending', 'confirmed', 'seated', 'no_show', 'cancelled'] as const;
type Status = (typeof STATUSES)[number];

interface ReservationRow {
  id: string;
  branch_id: string;
  guest_id: string | null;
  table_id: string | null;
  table_label: string | null;
  guest_name: string | null;
  guest_phone: string | null;
  party_size: number;
  slot: string;
  status: Status;
  source: string;
}

interface ReservationSelectRow {
  id: string;
  branchId: string;
  guestId: string | null;
  tableId: string | null;
  tableLabel: string | null;
  guestName: string | null;
  guestPhone: string | null;
  partySize: number;
  slot: Date;
  status: string;
  source: string;
}

/** MGT-05: reservations with the SQL partial unique index as the double-booking guard. */
@Injectable()
export class ReservationsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async list(
    orgId: string,
    branchId: string,
    date?: string,
  ): Promise<{ reservations: ReservationRow[] }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const day = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
      if (Number.isNaN(day.getTime())) throw badRequest('Invalid date');
      const start = new Date(day);
      start.setUTCHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setUTCDate(end.getUTCDate() + 1);

      const rows = await tx
        .select(this.rowShape)
        .from(reservations)
        .leftJoin(restaurantTables, eq(reservations.tableId, restaurantTables.id))
        .leftJoin(guests, eq(reservations.guestId, guests.id))
        .where(
          and(
            eq(reservations.branchId, branchId),
            gte(reservations.slot, start),
            lt(reservations.slot, end),
          ),
        )
        .orderBy(asc(reservations.slot));
      return { reservations: rows.map((row) => this.toRow(row)) };
    });
  }

  async create(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: CreateReservationDto;
  }): Promise<ReservationRow> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const slot = new Date(input.dto.slot);
        if (Number.isNaN(slot.getTime())) throw badRequest('Invalid slot');

        if (input.dto.table_id) await this.assertTable(tx, input.dto.table_id, input.branchId);

        try {
          const [created] = await tx
            .insert(reservations)
            .values({
              branchId: input.branchId,
              guestId: input.dto.guest_id ?? null,
              tableId: input.dto.table_id ?? null,
              partySize: input.dto.party_size,
              slot,
              status: 'pending',
              source: input.dto.source ?? 'phone',
            })
            .returning();
          if (!created) throw new Error('reservation insert returned no row');

          await this.outbox.appendDrizzle(tx, {
            aggregateType: 'reservation',
            aggregateId: created.id,
            eventType: 'reservation.created',
            branchId: input.branchId,
            payload: {
              reservation_id: created.id,
              slot: created.slot.toISOString(),
              party_size: created.partySize,
              status: 'pending',
              guest_id: created.guestId,
            },
          });

          await this.audit.recordDrizzle(tx, {
            orgId: input.orgId,
            branchId: input.branchId,
            actorId: input.staffId,
            actorRole: 'manager',
            action: 'reservation.created',
            entity: 'reservations',
            entityId: created.id,
            after: { slot: created.slot.toISOString(), party_size: created.partySize },
          });

          return this.toRow(await this.selectOne(tx, created.id));
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw conflict(
              'slot-taken',
              'That table is already booked',
              'Pick another table or time slot.',
            );
          }
          throw error;
        }
      },
    );
  }

  async update(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    reservationId: string;
    dto: UpdateReservationDto;
  }): Promise<ReservationRow> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [current] = await tx
          .select({ id: reservations.id, status: reservations.status, slot: reservations.slot })
          .from(reservations)
          .where(
            and(
              eq(reservations.id, input.reservationId),
              eq(reservations.branchId, input.branchId),
            ),
          )
          .limit(1);
        if (!current) throw notFound('Reservation not found');

        if (input.dto.table_id) await this.assertTable(tx, input.dto.table_id, input.branchId);

        const slot = input.dto.slot ? new Date(input.dto.slot) : undefined;
        if (slot && Number.isNaN(slot.getTime())) throw badRequest('Invalid slot');

        try {
          const [updated] = await tx
            .update(reservations)
            .set({
              ...(input.dto.table_id !== undefined ? { tableId: input.dto.table_id } : {}),
              ...(input.dto.party_size !== undefined ? { partySize: input.dto.party_size } : {}),
              ...(slot ? { slot } : {}),
              ...(input.dto.status ? { status: input.dto.status } : {}),
            })
            .where(eq(reservations.id, current.id))
            .returning();
          if (!updated) throw notFound('Reservation not found');

          await this.outbox.appendDrizzle(tx, {
            aggregateType: 'reservation',
            aggregateId: updated.id,
            eventType: 'reservation.updated',
            branchId: input.branchId,
            payload: {
              reservation_id: updated.id,
              slot: updated.slot.toISOString(),
              party_size: updated.partySize,
              status: updated.status as Status,
              guest_id: updated.guestId,
            },
          });

          await this.audit.recordDrizzle(tx, {
            orgId: input.orgId,
            branchId: input.branchId,
            actorId: input.staffId,
            actorRole: 'manager',
            action: 'reservation.updated',
            entity: 'reservations',
            entityId: updated.id,
            before: { status: current.status, slot: current.slot.toISOString() },
            after: { status: updated.status },
          });

          return this.toRow(await this.selectOne(tx, updated.id));
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw conflict(
              'slot-taken',
              'That table is already booked',
              'Pick another table or time slot.',
            );
          }
          throw error;
        }
      },
    );
  }

  private readonly rowShape = {
    id: reservations.id,
    branchId: reservations.branchId,
    guestId: reservations.guestId,
    tableId: reservations.tableId,
    tableLabel: restaurantTables.label,
    guestName: guests.fullName,
    guestPhone: guests.phone,
    partySize: reservations.partySize,
    slot: reservations.slot,
    status: reservations.status,
    source: reservations.source,
  };

  private async assertTable(tx: Transaction, tableId: string, branchId: string): Promise<void> {
    const [table] = await tx
      .select({ id: restaurantTables.id })
      .from(restaurantTables)
      .where(and(eq(restaurantTables.id, tableId), eq(restaurantTables.branchId, branchId)))
      .limit(1);
    if (!table) throw notFound('Table not found');
  }

  private async selectOne(tx: Transaction, id: string): Promise<ReservationSelectRow> {
    const [row] = await tx
      .select(this.rowShape)
      .from(reservations)
      .leftJoin(restaurantTables, eq(reservations.tableId, restaurantTables.id))
      .leftJoin(guests, eq(reservations.guestId, guests.id))
      .where(eq(reservations.id, id))
      .limit(1);
    if (!row) throw notFound('Reservation not found');
    return row;
  }

  private toRow(row: ReservationSelectRow): ReservationRow {
    return {
      id: row.id,
      branch_id: row.branchId,
      guest_id: row.guestId,
      table_id: row.tableId,
      table_label: row.tableLabel,
      guest_name: row.guestName,
      guest_phone: row.guestPhone,
      party_size: row.partySize,
      slot: row.slot.toISOString(),
      status: (STATUSES as readonly string[]).includes(row.status)
        ? (row.status as Status)
        : 'pending',
      source: row.source,
    };
  }
}

/**
 * Prisma P2002 and Postgres 23505 both mean the partial unique index fired.
 * Drizzle wraps driver errors in `DrizzleQueryError`, so unwrap `cause`.
 */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (code === 'P2002' || code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Kept for type-only imports in tests. */
export type { ReservationRow };
