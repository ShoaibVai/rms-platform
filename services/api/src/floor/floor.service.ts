import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
import { TABLE_STATUSES } from '@rms/shared-types';
import type { Shift } from '@rms/shared-types';

type TableStatus = (typeof TABLE_STATUSES)[number];
import type { FloorResponse as FloorResponseType } from '@rms/shared-types';
import { money } from '../platform/money.js';
import { conflict, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { AuditService } from '../audit/audit.service.js';

const OPEN_ORDER_STATUSES = ['placed', 'fired', 'partially_ready', 'ready', 'served', 'unpaid'];

const ALLOWED_TRANSITIONS: Record<string, readonly string[]> = {
  available: ['occupied', 'reserved', 'blocked', 'dirty'],
  occupied: ['dirty', 'available'],
  reserved: ['occupied', 'available'],
  dirty: ['available', 'blocked'],
  blocked: ['available'],
};

/**
 * Floor bounded context (ADR-001): owns `restaurant_tables` and `floor_zones`.
 * Ordering calls `markOccupied` inside its own transaction instead of writing the
 * table row directly.
 */
@Injectable()
export class FloorService {
  constructor(
    private readonly tenant: TenantService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async getFloor(orgId: string, branchId: string): Promise<FloorResponseType> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [zones, tables, openOrders] = await Promise.all([
        tx.floorZone.findMany({
          where: { branchId },
          orderBy: { sort: 'asc' },
          include: { tables: { orderBy: { label: 'asc' } } },
        }),
        tx.restaurantTable.findMany({ where: { branchId }, orderBy: { label: 'asc' } }),
        tx.order.findMany({
          where: { branchId, status: { in: OPEN_ORDER_STATUSES } },
          select: { id: true, tableId: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
      ]);

      const openByTable = new Map<string, string>();
      for (const order of openOrders) {
        if (order.tableId && !openByTable.has(order.tableId))
          openByTable.set(order.tableId, order.id);
      }

      const toWire = (
        table: (typeof tables)[number],
      ): FloorResponseType['zones'][number]['tables'][number] => ({
        id: table.id,
        zone_id: table.zoneId,
        label: table.label,
        seats: table.seats,
        shape: (['square', 'round', 'rect'] as const).includes(table.shape as 'square')
          ? (table.shape as 'square' | 'round' | 'rect')
          : 'square',
        x: table.x,
        y: table.y,
        status: table.status as TableStatus,
        open_order_id: openByTable.get(table.id) ?? null,
      });

      const zoned = zones.map((zone) => ({
        id: zone.id,
        name: zone.name,
        sort: zone.sort,
        tables: zone.tables.map(toWire),
      }));

      // Tables are optional members of a zone; render orphans under a stable bucket.
      const zoneIds = new Set(zones.map((zone) => zone.id));
      const orphans = tables.filter((table) => !table.zoneId || !zoneIds.has(table.zoneId));
      if (orphans.length > 0) {
        zoned.push({
          id: branchId,
          name: 'Unassigned',
          sort: 9_999,
          tables: orphans.map(toWire),
        });
      }

      return { branch_id: branchId, zones: zoned };
    });
  }

  async setTableStatus(input: {
    orgId: string;
    branchId: string;
    tableId: string;
    status: TableStatus;
    actorId: string;
    actorRole: string | null;
  }): Promise<FloorResponseType['zones'][number]['tables'][number]> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const table = await tx.restaurantTable.findFirst({
          where: { id: input.tableId, branchId: input.branchId },
        });
        if (!table) throw notFound('Table not found');

        const allowed = ALLOWED_TRANSITIONS[table.status] ?? [];
        if (table.status !== input.status && !allowed.includes(input.status)) {
          throw conflict(
            'invalid-table-transition',
            'Invalid table transition',
            `Table ${table.label} cannot go from ${table.status} to ${input.status}.`,
          );
        }

        const openOrder = await tx.order.findFirst({
          where: { tableId: table.id, status: { in: OPEN_ORDER_STATUSES } },
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        });

        const updated = await tx.restaurantTable.update({
          where: { id: table.id },
          data: { status: input.status },
        });

        await this.outbox.append(tx, {
          aggregateType: 'restaurant_table',
          aggregateId: table.id,
          eventType: 'table.status_changed',
          branchId: input.branchId,
          payload: {
            table_id: table.id,
            label: table.label,
            status: input.status,
            open_order_id: openOrder?.id ?? null,
            seats: table.seats,
          },
        });

        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.actorId,
          actorRole: input.actorRole,
          action: 'floor.table_status_changed',
          entity: 'restaurant_tables',
          entityId: table.id,
          before: { status: table.status },
          after: { status: updated.status },
        });

        return {
          id: updated.id,
          zone_id: updated.zoneId,
          label: updated.label,
          seats: updated.seats,
          shape: (['square', 'round', 'rect'] as const).includes(updated.shape as 'square')
            ? (updated.shape as 'square' | 'round' | 'rect')
            : 'square',
          x: updated.x,
          y: updated.y,
          status: updated.status as TableStatus,
          open_order_id: openOrder?.id ?? null,
        };
      },
    );
  }

  /**
   * Called by ordering inside the order transaction: seat the table and publish the
   * floor delta in the same commit (ADR-003).
   */
  async markOccupied(
    tx: Prisma.TransactionClient,
    input: { branchId: string; tableId: string; orderId: string },
  ): Promise<void> {
    const table = await tx.restaurantTable.findFirst({
      where: { id: input.tableId, branchId: input.branchId },
      select: { id: true, label: true, seats: true, status: true },
    });
    if (!table) return;

    if (table.status !== 'occupied') {
      await tx.restaurantTable.update({ where: { id: table.id }, data: { status: 'occupied' } });
    }

    await this.outbox.append(tx, {
      aggregateType: 'restaurant_table',
      aggregateId: table.id,
      eventType: 'table.status_changed',
      branchId: input.branchId,
      payload: {
        table_id: table.id,
        label: table.label,
        status: 'occupied',
        open_order_id: input.orderId,
        seats: table.seats,
      },
    });
  }

  /**
   * Called by payments when an order settles: the table becomes `dirty` and the floor
   * widget updates in the same commit.
   */
  async markDirty(
    tx: Prisma.TransactionClient,
    input: { branchId: string; tableId: string },
  ): Promise<void> {
    const table = await tx.restaurantTable.findFirst({
      where: { id: input.tableId, branchId: input.branchId },
      select: { id: true, label: true, seats: true, status: true },
    });
    if (!table || table.status === 'dirty') return;

    await tx.restaurantTable.update({ where: { id: table.id }, data: { status: 'dirty' } });
    await this.outbox.append(tx, {
      aggregateType: 'restaurant_table',
      aggregateId: table.id,
      eventType: 'table.status_changed',
      branchId: input.branchId,
      payload: {
        table_id: table.id,
        label: table.label,
        status: 'dirty',
        open_order_id: null,
        seats: table.seats,
      },
    });
  }

  /** Floor facade: table label for receipts/help requests, without foreign model access. */
  async tableLabel(
    tx: Prisma.TransactionClient,
    branchId: string,
    tableId: string,
  ): Promise<{ id: string; label: string } | null> {
    const table = await tx.restaurantTable.findFirst({
      where: { id: tableId, branchId },
      select: { id: true, label: true },
    });
    return table;
  }

  /** MGT-04: replace a branch's zones/tables atomically (SCR-12, UI-30). */
  async replaceFloorPlan(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    zones: Array<{
      id?: string;
      name: string;
      sort: number;
      tables: Array<{
        id?: string;
        label: string;
        seats: number;
        shape: 'square' | 'round' | 'rect';
        x: number;
        y: number;
      }>;
    }>;
  }): Promise<FloorResponseType> {
    try {
      await this.tenant.transactionFor(
        { orgId: input.orgId, branchIds: [input.branchId] },
        async (tx) => {
          const [existingZones, existingTables] = await Promise.all([
            tx.floorZone.findMany({ where: { branchId: input.branchId } }),
            tx.restaurantTable.findMany({ where: { branchId: input.branchId } }),
          ]);

          const keptTableIds = new Set(
            input.zones
              .flatMap((zone) => zone.tables.map((table) => table.id))
              .filter((id): id is string => Boolean(id)),
          );
          const removedTables = existingTables.filter((table) => !keptTableIds.has(table.id));
          if (removedTables.length > 0) {
            const ids = removedTables.map((table) => table.id);
            const [openOrder, reservation] = await Promise.all([
              tx.order.findFirst({
                where: { tableId: { in: ids }, status: { in: OPEN_ORDER_STATUSES } },
                select: { orderNo: true },
              }),
              tx.reservation.findFirst({
                where: {
                  tableId: { in: ids },
                  status: { in: ['pending', 'confirmed', 'seated'] },
                },
                select: { id: true },
              }),
            ]);
            if (openOrder) {
              throw conflict(
                'table-in-use',
                'Table has an open order',
                `Close order ${openOrder.orderNo} before removing its table.`,
              );
            }
            if (reservation) {
              throw conflict(
                'table-reserved',
                'Table has a reservation',
                'Cancel or move the reservation before removing the table.',
              );
            }
            await tx.restaurantTable.deleteMany({ where: { id: { in: ids } } });
          }

          const keptZoneIds = new Set(
            input.zones.map((zone) => zone.id).filter((id): id is string => Boolean(id)),
          );
          const removedZones = existingZones.filter((zone) => !keptZoneIds.has(zone.id));
          if (removedZones.length > 0) {
            await tx.floorZone.deleteMany({
              where: { id: { in: removedZones.map((zone) => zone.id) } },
            });
          }

          const existingZoneIds = new Set(existingZones.map((zone) => zone.id));
          for (const zone of input.zones) {
            let zoneId: string;
            if (zone.id && existingZoneIds.has(zone.id)) {
              await tx.floorZone.update({
                where: { id: zone.id },
                data: { name: zone.name, sort: zone.sort },
              });
              zoneId = zone.id;
            } else {
              const created = await tx.floorZone.create({
                data: { branchId: input.branchId, name: zone.name, sort: zone.sort },
              });
              zoneId = created.id;
            }

            for (const table of zone.tables) {
              const existing = existingTables.find((row) => row.id === table.id);
              if (existing) {
                await tx.restaurantTable.update({
                  where: { id: existing.id },
                  data: {
                    zoneId,
                    label: table.label,
                    seats: table.seats,
                    shape: table.shape,
                    x: table.x,
                    y: table.y,
                  },
                });
              } else {
                await tx.restaurantTable.create({
                  data: {
                    branchId: input.branchId,
                    zoneId,
                    label: table.label,
                    seats: table.seats,
                    shape: table.shape,
                    x: table.x,
                    y: table.y,
                    qrToken: `qr-${randomUUID()}`,
                  },
                });
              }
            }
          }

          await this.audit.record(tx, {
            orgId: input.orgId,
            branchId: input.branchId,
            actorId: input.staffId,
            actorRole: 'manager',
            action: 'floor.plan_updated',
            entity: 'branches',
            entityId: input.branchId,
            after: {
              zones: input.zones.length,
              tables: input.zones.reduce((sum, zone) => sum + zone.tables.length, 0),
            },
          });
        },
      );
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw conflict(
          'duplicate-table-label',
          'Two tables share a label',
          'Table labels must be unique within a branch.',
        );
      }
      throw error;
    }
    return this.getFloor(input.orgId, input.branchId);
  }

  async currentShift(orgId: string, branchId: string, staffId: string): Promise<Shift | null> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const shift = await tx.shift.findFirst({
        where: { branchId, staffId, status: 'open' },
        orderBy: { openedAt: 'desc' },
      });
      return shift ? this.toShift(shift) : null;
    });
  }

  /** OPS-08: cash reconciliation. Expected = float + captured cash during the shift. */
  async closeShift(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    shiftId: string;
    countedCash: string;
    actorRole: string | null;
  }): Promise<Shift & { variance: string }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const shift = await tx.shift.findFirst({
          where: { id: input.shiftId, branchId: input.branchId, staffId: input.staffId },
        });
        if (!shift) throw notFound('Shift not found');
        if (shift.status !== 'open') {
          throw conflict('shift-closed', 'Shift already closed', 'This shift is no longer open.');
        }

        const cash = await tx.payment.aggregate({
          where: {
            branchId: input.branchId,
            method: 'cash',
            status: 'captured',
            capturedAt: { gte: shift.openedAt },
          },
          _sum: { amount: true },
        });

        const expected = new PrismaNs.Decimal(shift.openingFloat).add(cash._sum.amount ?? 0);
        const counted = new PrismaNs.Decimal(input.countedCash);
        const variance = counted.sub(expected).toDecimalPlaces(2, PrismaNs.Decimal.ROUND_HALF_UP);

        const closed = await tx.shift.update({
          where: { id: shift.id },
          data: {
            closedAt: new Date(),
            countedCash: counted,
            expectedCash: expected,
            cashVariance: variance,
            status: 'closed',
          },
        });

        await this.outbox.append(tx, {
          aggregateType: 'shift',
          aggregateId: shift.id,
          eventType: 'shift.closed',
          branchId: input.branchId,
          payload: {
            shift_id: shift.id,
            staff_id: shift.staffId,
            variance: money(variance),
          },
        });

        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: input.actorRole,
          action: 'shift.closed',
          entity: 'shifts',
          entityId: shift.id,
          before: { status: shift.status },
          after: { status: 'closed', variance: money(variance) },
        });

        return { ...this.toShift(closed), variance: money(variance) };
      },
    );
  }

  private toShift(shift: {
    id: string;
    branchId: string;
    staffId: string;
    openedAt: Date;
    closedAt: Date | null;
    openingFloat: PrismaNs.Decimal;
    countedCash: PrismaNs.Decimal | null;
    expectedCash: PrismaNs.Decimal | null;
    cashVariance: PrismaNs.Decimal | null;
    status: string;
  }): Shift {
    return {
      id: shift.id,
      branch_id: shift.branchId,
      staff_id: shift.staffId,
      opened_at: shift.openedAt.toISOString(),
      closed_at: shift.closedAt?.toISOString() ?? null,
      opening_float: money(shift.openingFloat),
      counted_cash: shift.countedCash === null ? null : money(shift.countedCash),
      expected_cash: shift.expectedCash === null ? null : money(shift.expectedCash),
      cash_variance: shift.cashVariance === null ? null : money(shift.cashVariance),
      status: shift.status === 'closed' ? 'closed' : 'open',
    };
  }
}
