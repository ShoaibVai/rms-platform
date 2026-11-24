import { Injectable } from '@nestjs/common';
import { Prisma as PrismaNs } from '@prisma/client';
import { money } from '../platform/money.js';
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

function row(
  key: string,
  label: string,
  orders: number,
  covers: number,
  revenue: PrismaNs.Decimal,
): SalesRow {
  const avg = orders > 0 ? revenue.div(orders) : new PrismaNs.Decimal(0);
  return {
    key,
    label,
    orders,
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const orders = await tx.order.findMany({
        where: { branchId, businessDate: day, status: 'closed' },
        select: {
          id: true,
          total: true,
          placedAt: true,
          createdAt: true,
          items: {
            where: { status: { not: 'voided' } },
            select: {
              menuItemId: true,
              nameSnapshot: true,
              qty: true,
              unitPriceSnapshot: true,
              station: true,
            },
          },
        },
      });

      const totalRevenue = orders.reduce(
        (sum, order) => sum.add(order.total),
        new PrismaNs.Decimal(0),
      );

      if (by === 'hour') {
        const buckets = new Map<string, { orders: number; revenue: PrismaNs.Decimal }>();
        for (const order of orders) {
          const at = order.placedAt ?? order.createdAt;
          const hour = `${String(at.getHours()).padStart(2, '0')}:00`;
          const bucket = buckets.get(hour) ?? {
            orders: 0,
            revenue: new PrismaNs.Decimal(0),
          };
          bucket.orders += 1;
          bucket.revenue = bucket.revenue.add(order.total);
          buckets.set(hour, bucket);
        }
        const rows = [...buckets.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([hour, bucket]) => row(hour, hour, bucket.orders, bucket.orders, bucket.revenue));
        return {
          rows,
          totals: this.totals(orders.length, orders.length, totalRevenue),
        };
      }

      const groups = new Map<
        string,
        { label: string; orders: Set<string>; qty: number; revenue: PrismaNs.Decimal }
      >();
      for (const order of orders) {
        for (const item of order.items) {
          const key = by === 'item' ? item.menuItemId : item.station;
          const label = by === 'item' ? item.nameSnapshot : item.station;
          const group = groups.get(key) ?? {
            label,
            orders: new Set<string>(),
            qty: 0,
            revenue: new PrismaNs.Decimal(0),
          };
          group.orders.add(order.id);
          group.qty += item.qty;
          group.revenue = group.revenue.add(item.unitPriceSnapshot.mul(item.qty));
          groups.set(key, group);
        }
      }
      const rows = [...groups.entries()]
        .map(([key, group]) => row(key, group.label, group.orders.size, group.qty, group.revenue))
        .sort((a, b) => Number(b.revenue) - Number(a.revenue));
      return { rows, totals: this.totals(orders.length, orders.length, totalRevenue) };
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const sessions = await tx.voiceSession.findMany({
        where: { branchId, startedAt: { gte: start, lt: end } },
        select: { outcome: true, turnCount: true, totalLatencyMs: true },
      });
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const weekAgo = new Date(day);
      weekAgo.setUTCDate(weekAgo.getUTCDate() - 7);

      const [today, week, stock, voice] = await Promise.all([
        tx.order.findMany({
          where: { branchId, businessDate: day, status: 'closed' },
          select: { total: true, items: { select: { nameSnapshot: true, qty: true } } },
        }),
        tx.order.findMany({
          where: {
            branchId,
            businessDate: { gte: weekAgo, lt: day },
            status: 'closed',
          },
          select: { businessDate: true, total: true },
        }),
        tx.branchInventory.findMany({
          where: { branchId },
          include: { ingredient: { select: { name: true } } },
        }),
        tx.voiceSession.findMany({
          where: { branchId, startedAt: { gte: day } },
          select: { outcome: true },
        }),
      ]);

      const todayRevenue = today.reduce(
        (sum, order) => sum.add(order.total),
        new PrismaNs.Decimal(0),
      );
      const days = new Set(week.map((order) => order.businessDate.toISOString()));
      const weekRevenue = week.reduce(
        (sum, order) => sum.add(order.total),
        new PrismaNs.Decimal(0),
      );
      const average = days.size > 0 ? weekRevenue.div(days.size) : new PrismaNs.Decimal(0);
      const lowStock = stock.filter(
        (row) => row.reorderLevel.gt(0) && row.qtyOnHand.lte(row.reorderLevel),
      );
      const byItem = new Map<string, number>();
      for (const order of today) {
        for (const item of order.items) {
          byItem.set(item.nameSnapshot, (byItem.get(item.nameSnapshot) ?? 0) + item.qty);
        }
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
                  .map((row) => row.ingredient.name)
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
    orders: number,
    covers: number,
    revenue: PrismaNs.Decimal,
  ): { orders: number; covers: number; revenue: string; avg_ticket: string } {
    return {
      orders,
      covers,
      revenue: money(revenue),
      avg_ticket: money(orders > 0 ? revenue.div(orders) : new PrismaNs.Decimal(0)),
    };
  }
}
