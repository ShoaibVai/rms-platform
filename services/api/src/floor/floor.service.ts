import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  Decimal,
  desc,
  eq,
  floorZones,
  gte,
  inArray,
  money,
  orders,
  payments,
  reservations,
  restaurantTables,
  shifts,
  sql,
} from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import { TABLE_STATUSES } from '@rms/shared-types';
import type { FloorResponse as FloorResponseType, Shift } from '@rms/shared-types';
import { conflict, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { AuditService } from '../audit/audit.service.js';

type TableStatus = (typeof TABLE_STATUSES)[number];

const OPEN_ORDER_STATUSES = ['placed', 'fired', 'partially_ready', 'ready', 'served', 'unpaid'];

const ALLOWED_TRANSITIONS: Record<string, readonly string[]> = {
  available: ['occupied', 'reserved', 'blocked', 'dirty'],
  occupied: ['dirty', 'available'],
  reserved: ['occupied', 'available'],
  dirty: ['available', 'blocked'],
  blocked: ['available'],
};

type TableRow = typeof restaurantTables.$inferSelect;
type ShiftRow = typeof shifts.$inferSelect;

function shapeOf(value: string): 'square' | 'round' | 'rect' {
  return (['square', 'round', 'rect'] as const).includes(value as 'square')
    ? (value as 'square' | 'round' | 'rect')
    : 'square';
}

/**
 * Floor bounded context (ADR-001): owns `restaurant_tables` and `floor_zones`.
 * Ordering calls `markOccupied` inside its own transaction instead of writing the
 * table row directly.
 *
 * Every write runs on the Drizzle tenant transaction (ADR-011); facade methods
 * accept the caller's `Transaction` so the domain write and outbox commit once.
 */
@Injectable()
export class FloorService {
  constructor(
    private readonly tenant: TenantService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async getFloor(orgId: string, branchId: string): Promise<FloorResponseType> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      // A pg client cannot execute two statements at once; keep these sequential.
      const zones = await tx
        .select()
        .from(floorZones)
        .where(eq(floorZones.branchId, branchId))
        .orderBy(asc(floorZones.sort));
      const tables = await tx
        .select()
        .from(restaurantTables)
        .where(eq(restaurantTables.branchId, branchId))
        .orderBy(asc(restaurantTables.label));
      const openOrders = await tx
        .select({ id: orders.id, tableId: orders.tableId, createdAt: orders.createdAt })
        .from(orders)
        .where(and(eq(orders.branchId, branchId), inArray(orders.status, OPEN_ORDER_STATUSES)))
        .orderBy(asc(orders.createdAt));

      const openByTable = new Map<string, string>();
      for (const order of openOrders) {
        if (order.tableId && !openByTable.has(order.tableId))
          openByTable.set(order.tableId, order.id);
      }

      const toWire = (table: TableRow): FloorResponseType['zones'][number]['tables'][number] => ({
        id: table.id,
        zone_id: table.zoneId,
        label: table.label,
        seats: table.seats,
        shape: shapeOf(table.shape),
        x: table.x,
        y: table.y,
        status: table.status as TableStatus,
        open_order_id: openByTable.get(table.id) ?? null,
      });

      const zoned = zones.map((zone) => ({
        id: zone.id,
        name: zone.name,
        sort: zone.sort,
        tables: tables.filter((table) => table.zoneId === zone.id).map(toWire),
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [table] = await tx
          .select()
          .from(restaurantTables)
          .where(
            and(
              eq(restaurantTables.id, input.tableId),
              eq(restaurantTables.branchId, input.branchId),
            ),
          )
          .limit(1);
        if (!table) throw notFound('Table not found');

        const allowed = ALLOWED_TRANSITIONS[table.status] ?? [];
        if (table.status !== input.status && !allowed.includes(input.status)) {
          throw conflict(
            'invalid-table-transition',
            'Invalid table transition',
            `Table ${table.label} cannot go from ${table.status} to ${input.status}.`,
          );
        }

        const [openOrder] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(and(eq(orders.tableId, table.id), inArray(orders.status, OPEN_ORDER_STATUSES)))
          .orderBy(asc(orders.createdAt))
          .limit(1);

        const [updated] = await tx
          .update(restaurantTables)
          .set({ status: input.status })
          .where(eq(restaurantTables.id, table.id))
          .returning();
        if (!updated) throw notFound('Table not found');

        await this.outbox.appendDrizzle(tx, {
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

        await this.audit.recordDrizzle(tx, {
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
          shape: shapeOf(updated.shape),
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
    tx: Transaction,
    input: { branchId: string; tableId: string; orderId: string },
  ): Promise<void> {
    const [table] = await tx
      .select({
        id: restaurantTables.id,
        label: restaurantTables.label,
        seats: restaurantTables.seats,
        status: restaurantTables.status,
      })
      .from(restaurantTables)
      .where(
        and(eq(restaurantTables.id, input.tableId), eq(restaurantTables.branchId, input.branchId)),
      )
      .limit(1);
    if (!table) return;

    if (table.status !== 'occupied') {
      await tx
        .update(restaurantTables)
        .set({ status: 'occupied' })
        .where(eq(restaurantTables.id, table.id));
    }

    await this.outbox.appendDrizzle(tx, {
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
  async markDirty(tx: Transaction, input: { branchId: string; tableId: string }): Promise<void> {
    const [table] = await tx
      .select({
        id: restaurantTables.id,
        label: restaurantTables.label,
        seats: restaurantTables.seats,
        status: restaurantTables.status,
      })
      .from(restaurantTables)
      .where(
        and(eq(restaurantTables.id, input.tableId), eq(restaurantTables.branchId, input.branchId)),
      )
      .limit(1);
    if (!table || table.status === 'dirty') return;

    await tx
      .update(restaurantTables)
      .set({ status: 'dirty' })
      .where(eq(restaurantTables.id, table.id));
    await this.outbox.appendDrizzle(tx, {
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
    tx: Transaction,
    branchId: string,
    tableId: string,
  ): Promise<{ id: string; label: string } | null> {
    const [table] = await tx
      .select({ id: restaurantTables.id, label: restaurantTables.label })
      .from(restaurantTables)
      .where(and(eq(restaurantTables.id, tableId), eq(restaurantTables.branchId, branchId)))
      .limit(1);
    return table ?? null;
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
      await this.tenant.drizzleTransactionFor(
        { orgId: input.orgId, branchIds: [input.branchId] },
        async (tx) => {
          const existingZones = await tx
            .select()
            .from(floorZones)
            .where(eq(floorZones.branchId, input.branchId));
          const existingTables = await tx
            .select()
            .from(restaurantTables)
            .where(eq(restaurantTables.branchId, input.branchId));

          const keptTableIds = new Set(
            input.zones
              .flatMap((zone) => zone.tables.map((table) => table.id))
              .filter((id): id is string => Boolean(id)),
          );
          const removedTables = existingTables.filter((table) => !keptTableIds.has(table.id));
          if (removedTables.length > 0) {
            const ids = removedTables.map((table) => table.id);
            // Sequential queries: one pg connection cannot run two at once.
            const [openOrder] = await tx
              .select({ orderNo: orders.orderNo })
              .from(orders)
              .where(and(inArray(orders.tableId, ids), inArray(orders.status, OPEN_ORDER_STATUSES)))
              .limit(1);
            const [reservation] = await tx
              .select({ id: reservations.id })
              .from(reservations)
              .where(
                and(
                  inArray(reservations.tableId, ids),
                  inArray(reservations.status, ['pending', 'confirmed', 'seated']),
                ),
              )
              .limit(1);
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
            await tx.delete(restaurantTables).where(inArray(restaurantTables.id, ids));
          }

          const keptZoneIds = new Set(
            input.zones.map((zone) => zone.id).filter((id): id is string => Boolean(id)),
          );
          const removedZones = existingZones.filter((zone) => !keptZoneIds.has(zone.id));
          if (removedZones.length > 0) {
            await tx.delete(floorZones).where(
              inArray(
                floorZones.id,
                removedZones.map((zone) => zone.id),
              ),
            );
          }

          const existingZoneIds = new Set(existingZones.map((zone) => zone.id));
          for (const zone of input.zones) {
            let zoneId: string;
            if (zone.id && existingZoneIds.has(zone.id)) {
              await tx
                .update(floorZones)
                .set({ name: zone.name, sort: zone.sort })
                .where(eq(floorZones.id, zone.id));
              zoneId = zone.id;
            } else {
              const [created] = await tx
                .insert(floorZones)
                .values({ branchId: input.branchId, name: zone.name, sort: zone.sort })
                .returning({ id: floorZones.id });
              if (!created) throw new Error('floor zone insert returned no row');
              zoneId = created.id;
            }

            for (const table of zone.tables) {
              const existing = existingTables.find((row) => row.id === table.id);
              if (existing) {
                await tx
                  .update(restaurantTables)
                  .set({
                    zoneId,
                    label: table.label,
                    seats: table.seats,
                    shape: table.shape,
                    x: table.x,
                    y: table.y,
                  })
                  .where(eq(restaurantTables.id, existing.id));
              } else {
                await tx.insert(restaurantTables).values({
                  branchId: input.branchId,
                  zoneId,
                  label: table.label,
                  seats: table.seats,
                  shape: table.shape,
                  x: table.x,
                  y: table.y,
                  qrToken: `qr-${randomUUID()}`,
                });
              }
            }
          }

          await this.audit.recordDrizzle(tx, {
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
      if (isUniqueViolation(error)) {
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [shift] = await tx
        .select()
        .from(shifts)
        .where(
          and(
            eq(shifts.branchId, branchId),
            eq(shifts.staffId, staffId),
            eq(shifts.status, 'open'),
          ),
        )
        .orderBy(desc(shifts.openedAt))
        .limit(1);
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [shift] = await tx
          .select()
          .from(shifts)
          .where(
            and(
              eq(shifts.id, input.shiftId),
              eq(shifts.branchId, input.branchId),
              eq(shifts.staffId, input.staffId),
            ),
          )
          .limit(1);
        if (!shift) throw notFound('Shift not found');
        if (shift.status !== 'open') {
          throw conflict('shift-closed', 'Shift already closed', 'This shift is no longer open.');
        }

        const [cash] = await tx
          .select({ total: sql<string>`coalesce(sum(${payments.amount}), '0')` })
          .from(payments)
          .where(
            and(
              eq(payments.branchId, input.branchId),
              eq(payments.method, 'cash'),
              eq(payments.status, 'captured'),
              gte(payments.capturedAt, shift.openedAt),
            ),
          );

        const expected: Decimal = new Decimal(shift.openingFloat).add(cash?.total ?? '0');
        const counted: Decimal = new Decimal(input.countedCash);
        const variance = counted.sub(expected).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

        const [closed] = await tx
          .update(shifts)
          .set({
            closedAt: new Date(),
            countedCash: money(counted),
            expectedCash: money(expected),
            cashVariance: money(variance),
            status: 'closed',
          })
          .where(eq(shifts.id, shift.id))
          .returning();
        if (!closed) throw notFound('Shift not found');

        await this.outbox.appendDrizzle(tx, {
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

        await this.audit.recordDrizzle(tx, {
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

  private toShift(shift: ShiftRow): Shift {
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

/**
 * Drizzle wraps driver errors in `DrizzleQueryError`; the Postgres unique
 * violation is on `cause`. Keep the Prisma `P2002` branch for any residual code.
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
