import { Injectable } from '@nestjs/common';
import {
  and,
  branchInventory,
  Decimal,
  eq,
  gte,
  inArray,
  ingredients,
  lt,
  money,
  ne,
  orderItems,
  orders,
  voiceSessions,
} from '@rms/db/drizzle';
import { badRequest } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';

type GroupBy = 'item' | 'hour' | 'station';

interface SalesRow {
  key: string;
  label: string;
  orders: number;
  covers: number;
  revenue: string;
  avg_ticket: string;
}

function dayBounds(date?: string): { start: Date; end: Date; day: Date } {
  const base = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
  if (Number.isNaN(base.getTime())) throw badRequest('Invalid date');
  const start = new Date(base);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end, day: start };
}

/** `business_date` is a DATE column exposed as a YYYY-MM-DD string. */
function dayKey(day: Date): string {
  return day.toISOString().slice(0, 10);
}

function row(
  key: string,
  label: string,
  orderCount: number,
  covers: number,
  revenue: Decimal,
): SalesRow {
  const avg = orderCount > 0 ? revenue.div(orderCount) : new Decimal(0);
  return {
    key,
    label,
    orders: orderCount,
    covers,
    revenue: money(revenue),
    avg_ticket: money(avg),
  };
}

/** MGT-09/17/18: sales breakdowns and the voice funnel (read-only). */
@Injectable()
export class ReportsService {
  constructor(private readonly tenant: TenantService) {}

  async sales(
    orgId: string,
    branchId: string,
    by: GroupBy,
    date?: string,
  ): Promise<{
    rows: SalesRow[];
    totals: { orders: number; covers: number; revenue: string; avg_ticket: string };
  }> {
    const { day } = dayBounds(date);
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const dayOrders = await tx
        .select({
          id: orders.id,
          total: orders.total,
          placedAt: orders.placedAt,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .where(
          and(
            eq(orders.branchId, branchId),
            eq(orders.businessDate, dayKey(day)),
            eq(orders.status, 'closed'),
          ),
        );
      const orderIds = dayOrders.map((order) => order.id);
      const lines = orderIds.length
        ? await tx
            .select({
              orderId: orderItems.orderId,
              menuItemId: orderItems.menuItemId,
              nameSnapshot: orderItems.nameSnapshot,
              qty: orderItems.qty,
              unitPriceSnapshot: orderItems.unitPriceSnapshot,
              station: orderItems.station,
            })
            .from(orderItems)
            .where(and(inArray(orderItems.orderId, orderIds), ne(orderItems.status, 'voided')))
        : [];

      const totalRevenue = dayOrders.reduce((sum, order) => sum.add(order.total), new Decimal(0));

      if (by === 'hour') {
        const buckets = new Map<string, { orders: number; revenue: Decimal }>();
        for (const order of dayOrders) {
          const at = order.placedAt ?? order.createdAt;
          const hour = `${String(at.getHours()).padStart(2, '0')}:00`;
          const bucket = buckets.get(hour) ?? { orders: 0, revenue: new Decimal(0) };
          bucket.orders += 1;
          bucket.revenue = bucket.revenue.add(order.total);
          buckets.set(hour, bucket);
        }
        const rows = [...buckets.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([hour, bucket]) => row(hour, hour, bucket.orders, bucket.orders, bucket.revenue));
        return {
          rows,
          totals: this.totals(dayOrders.length, dayOrders.length, totalRevenue),
        };
      }

      const groups = new Map<
        string,
        { label: string; orders: Set<string>; qty: number; revenue: Decimal }
      >();
      for (const line of lines) {
        const key = by === 'item' ? line.menuItemId : line.station;
        const label = by === 'item' ? line.nameSnapshot : line.station;
        const group = groups.get(key) ?? {
          label,
          orders: new Set<string>(),
          qty: 0,
          revenue: new Decimal(0),
        };
        group.orders.add(line.orderId);
        group.qty += line.qty;
        group.revenue = group.revenue.add(new Decimal(line.unitPriceSnapshot).mul(line.qty));
        groups.set(key, group);
      }
      const rows = [...groups.entries()]
        .map(([key, group]) => row(key, group.label, group.orders.size, group.qty, group.revenue))
        .sort((a, b) => Number(b.revenue) - Number(a.revenue));
      return { rows, totals: this.totals(dayOrders.length, dayOrders.length, totalRevenue) };
    });
  }

  async voiceFunnel(
    orgId: string,
    branchId: string,
    date?: string,
  ): Promise<{
    sessions: number;
    converted: number;
    abandoned: number;
    handoff: number;
    avg_turns: number;
    avg_latency_ms: number;
  }> {
    const { start, end } = dayBounds(date);
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const sessions = await tx
        .select({
          outcome: voiceSessions.outcome,
          turnCount: voiceSessions.turnCount,
          totalLatencyMs: voiceSessions.totalLatencyMs,
        })
        .from(voiceSessions)
        .where(
          and(
            eq(voiceSessions.branchId, branchId),
            gte(voiceSessions.startedAt, start),
            lt(voiceSessions.startedAt, end),
          ),
        );
      const converted = sessions.filter((session) => session.outcome === 'converted').length;
      const abandoned = sessions.filter(
        (session) => session.outcome === 'abandoned' || session.outcome === 'error',
      ).length;
      const handoff = sessions.filter((session) => session.outcome === 'handoff').length;
      const turns = sessions.reduce((sum, session) => sum + session.turnCount, 0);
      const latency = sessions.reduce((sum, session) => sum + (session.totalLatencyMs ?? 0), 0);
      return {
        sessions: sessions.length,
        converted,
        abandoned,
        handoff,
        avg_turns: sessions.length > 0 ? Number((turns / sessions.length).toFixed(2)) : 0,
        avg_latency_ms: sessions.length > 0 ? Math.round(latency / sessions.length) : 0,
      };
    });
  }

  async insights(
    orgId: string,
    branchId: string,
    date?: string,
  ): Promise<{
    insights: Array<{
      id: string;
      title: string;
      detail: string;
      severity: 'info' | 'warn' | 'critical';
    }>;
  }> {
    const { day } = dayBounds(date);
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const weekAgo = new Date(day);
      weekAgo.setUTCDate(weekAgo.getUTCDate() - 7);
      const todayKey = dayKey(day);
      const weekAgoKey = dayKey(weekAgo);

      // One connection per transaction: run these sequentially (a pg client
      // cannot execute two queries at once).
      const today = await tx
        .select({ id: orders.id, total: orders.total })
        .from(orders)
        .where(
          and(
            eq(orders.branchId, branchId),
            eq(orders.businessDate, todayKey),
            eq(orders.status, 'closed'),
          ),
        );
      const week = await tx
        .select({ businessDate: orders.businessDate, total: orders.total })
        .from(orders)
        .where(
          and(
            eq(orders.branchId, branchId),
            gte(orders.businessDate, weekAgoKey),
            lt(orders.businessDate, todayKey),
            eq(orders.status, 'closed'),
          ),
        );
      const stock = await tx
        .select({
          qtyOnHand: branchInventory.qtyOnHand,
          reorderLevel: branchInventory.reorderLevel,
          ingredientName: ingredients.name,
        })
        .from(branchInventory)
        .innerJoin(ingredients, eq(branchInventory.ingredientId, ingredients.id))
        .where(eq(branchInventory.branchId, branchId));
      const voice = await tx
        .select({ outcome: voiceSessions.outcome })
        .from(voiceSessions)
        .where(and(eq(voiceSessions.branchId, branchId), gte(voiceSessions.startedAt, day)));

      const todayIds = today.map((order) => order.id);
      const todayLines = todayIds.length
        ? await tx
            .select({ nameSnapshot: orderItems.nameSnapshot, qty: orderItems.qty })
            .from(orderItems)
            .where(inArray(orderItems.orderId, todayIds))
        : [];

      const todayRevenue = today.reduce((sum, order) => sum.add(order.total), new Decimal(0));
      const days = new Set(week.map((order) => order.businessDate));
      const weekRevenue = week.reduce((sum, order) => sum.add(order.total), new Decimal(0));
      const average = days.size > 0 ? weekRevenue.div(days.size) : new Decimal(0);
      const lowStock = stock.filter(
        (entry) =>
          new Decimal(entry.reorderLevel).gt(0) &&
          new Decimal(entry.qtyOnHand).lte(entry.reorderLevel),
      );
      const byItem = new Map<string, number>();
      for (const line of todayLines) {
        byItem.set(line.nameSnapshot, (byItem.get(line.nameSnapshot) ?? 0) + line.qty);
      }
      const top = [...byItem.entries()].sort((a, b) => b[1] - a[1])[0];
      const converted = voice.filter((session) => session.outcome === 'converted').length;

      const insights: Array<{
        id: string;
        title: string;
        detail: string;
        severity: 'info' | 'warn' | 'critical';
      }> = [
        {
          id: 'forecast',
          title: 'Sales forecast',
          detail: average.gt(0)
            ? `Based on the last ${days.size} trading days, expect about ${money(average)} today. Current: ${money(todayRevenue)}.`
            : 'Not enough closed days yet for a forecast.',
          severity: 'info',
        },
        {
          id: 'top-item',
          title: 'Most ordered today',
          detail: top ? `${top[0]} leads with ${top[1]} sold.` : 'No items sold yet today.',
          severity: 'info',
        },
        {
          id: 'low-stock',
          title: 'Inventory attention',
          detail:
            lowStock.length > 0
              ? `${lowStock.length} ingredients are at/below reorder level: ${lowStock
                  .slice(0, 5)
                  .map((entry) => entry.ingredientName)
                  .join(', ')}.`
              : 'No ingredient is below its reorder level.',
          severity: lowStock.length > 0 ? 'warn' : 'info',
        },
        {
          id: 'voice',
          title: 'Voice conversion',
          detail:
            voice.length > 0
              ? `${converted}/${voice.length} voice sessions converted to orders today.`
              : 'No voice sessions today.',
          severity: 'info',
        },
      ];
      if (average.gt(0) && todayRevenue.lt(average.mul(0.7))) {
        insights.push({
          id: 'slow-day',
          title: 'Below recent average',
          detail: `Today is more than 30% below the ${money(average)} daily average.`,
          severity: 'warn',
        });
      }
      return { insights };
    });
  }

  private totals(
    orderCount: number,
    covers: number,
    revenue: Decimal,
  ): { orders: number; covers: number; revenue: string; avg_ticket: string } {
    return {
      orders: orderCount,
      covers,
      revenue: money(revenue),
      avg_ticket: money(orderCount > 0 ? revenue.div(orderCount) : new Decimal(0)),
    };
  }
}
