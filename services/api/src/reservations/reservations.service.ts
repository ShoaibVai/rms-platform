import { Injectable } from '@nestjs/common';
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const day = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
      if (Number.isNaN(day.getTime())) throw badRequest('Invalid date');
      const start = new Date(day);
      start.setUTCHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setUTCDate(end.getUTCDate() + 1);

      const rows = await tx.reservation.findMany({
        where: { branchId, slot: { gte: start, lt: end } },
        orderBy: { slot: 'asc' },
        include: {
          table: { select: { label: true } },
          guest: { select: { fullName: true, phone: true } },
        },
      });
      return { reservations: rows.map((row) => this.toRow(row)) };
    });
  }

  async create(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: CreateReservationDto;
  }): Promise<ReservationRow> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const slot = new Date(input.dto.slot);
        if (Number.isNaN(slot.getTime())) throw badRequest('Invalid slot');

        if (input.dto.table_id) {
          const table = await tx.restaurantTable.findFirst({
            where: { id: input.dto.table_id, branchId: input.branchId },
          });
          if (!table) throw notFound('Table not found');
        }

        try {
          const created = await tx.reservation.create({
            data: {
              branchId: input.branchId,
              guestId: input.dto.guest_id ?? null,
              tableId: input.dto.table_id ?? null,
              partySize: input.dto.party_size,
              slot,
              status: 'pending',
              source: input.dto.source ?? 'phone',
            },
            include: {
              table: { select: { label: true } },
              guest: { select: { fullName: true, phone: true } },
            },
          });

          await this.outbox.append(tx, {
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

          await this.audit.record(tx, {
            orgId: input.orgId,
            branchId: input.branchId,
            actorId: input.staffId,
            actorRole: 'manager',
            action: 'reservation.created',
            entity: 'reservations',
            entityId: created.id,
            after: { slot: created.slot.toISOString(), party_size: created.partySize },
          });

          return this.toRow(created);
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
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const current = await tx.reservation.findFirst({
          where: { id: input.reservationId, branchId: input.branchId },
        });
        if (!current) throw notFound('Reservation not found');

        if (input.dto.table_id) {
          const table = await tx.restaurantTable.findFirst({
            where: { id: input.dto.table_id, branchId: input.branchId },
          });
          if (!table) throw notFound('Table not found');
        }

        const slot = input.dto.slot ? new Date(input.dto.slot) : undefined;
        if (slot && Number.isNaN(slot.getTime())) throw badRequest('Invalid slot');

        try {
          const updated = await tx.reservation.update({
            where: { id: current.id },
            data: {
              ...(input.dto.table_id !== undefined ? { tableId: input.dto.table_id } : {}),
              ...(input.dto.party_size !== undefined ? { partySize: input.dto.party_size } : {}),
              ...(slot ? { slot } : {}),
              ...(input.dto.status ? { status: input.dto.status } : {}),
            },
            include: {
              table: { select: { label: true } },
              guest: { select: { fullName: true, phone: true } },
            },
          });

          await this.outbox.append(tx, {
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

          await this.audit.record(tx, {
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

          return this.toRow(updated);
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

  private toRow(row: {
    id: string;
    branchId: string;
    guestId: string | null;
    tableId: string | null;
    partySize: number;
    slot: Date;
    status: string;
    source: string;
    table: { label: string } | null;
    guest: { fullName: string | null; phone: string | null } | null;
  }): ReservationRow {
    return {
      id: row.id,
      branch_id: row.branchId,
      guest_id: row.guestId,
      table_id: row.tableId,
      table_label: row.table?.label ?? null,
      guest_name: row.guest?.fullName ?? null,
      guest_phone: row.guest?.phone ?? null,
      party_size: row.partySize,
      slot: row.slot.toISOString(),
      status: (STATUSES as readonly string[]).includes(row.status)
        ? (row.status as Status)
        : 'pending',
      source: row.source,
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

/** Kept for type-only imports in tests. */
export type { ReservationRow };
