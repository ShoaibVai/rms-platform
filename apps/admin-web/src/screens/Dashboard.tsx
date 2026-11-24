import type {
  AdminMenuItem,
  Branch,
  FloorResponse,
  KdsTicketsResponse,
  MenuResponse,
} from '@rms/shared-types';
import {
  Badge,
  Card,
  ErrorState,
  Skeleton,
  Stat,
  TicketAge,
  connectRealtime,
  formatMoney,
} from '@rms/ui-kit';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

export function DashboardScreen(): JSX.Element {
  const { session, branchId } = useAdmin();
  const [events, setEvents] = useState(0);

  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => api.get<Branch[]>('/a/branches'),
  });
  const items = useQuery({
    queryKey: ['admin-items'],
    queryFn: () => api.get<AdminMenuItem[]>('/a/menu/items'),
  });
  const menu = useQuery({
    queryKey: ['branch-menu', branchId],
    queryFn: () => api.get<MenuResponse>(`/a/branches/${branchId}/menu`),
    enabled: Boolean(branchId),
  });
  const floor = useQuery({
    queryKey: ['floor', branchId],
    queryFn: () => api.get<FloorResponse>(`/s/floor?branch_id=${branchId}`),
    enabled: Boolean(branchId),
    refetchInterval: 20_000,
  });
  const tickets = useQuery({
    queryKey: ['tickets', 'expo'],
    queryFn: () => api.get<KdsTicketsResponse>('/s/kds/tickets'),
    refetchInterval: 20_000,
  });
  const today = new Date().toISOString().slice(0, 10);
  const sales = useQuery({
    queryKey: ['dash-sales', branchId, today],
    queryFn: () =>
      api.get<{ rows: unknown[]; totals: { orders: number; revenue: string; avg_ticket: string } }>(
        `/a/branches/${branchId}/reports/sales?by=hour&date=${today}`,
      ),
    enabled: Boolean(branchId),
  });

  useEffect(() => {
    const connection = connectRealtime({
      namespace: '/admin',
      token: session.access_token,
      cursorKey: 'rms.admin.lastEventId',
      onEvent: () => setEvents((value) => value + 1),
      onResync: () => setEvents(0),
    });
    return () => connection.disconnect();
  }, [session.access_token]);

  if (branches.isPending || items.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (branches.isError || items.isError || !branches.data || !items.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Dashboard data unavailable." onRetry={() => void branches.refetch()} />
      </div>
    );
  }

  const branch = branches.data.find((candidate) => candidate.id === branchId);
  const byStation = new Map<string, number>();
  for (const item of items.data) {
    byStation.set(item.prep_station, (byStation.get(item.prep_station) ?? 0) + 1);
  }
  const chart = [...byStation.entries()].map(([station, count]) => ({ station, count }));
  const available = menu.data?.items.filter((item) => item.is_available).length ?? 0;

  return (
    <div className="admin-shell space-y-6 pt-6">
      <header className="space-y-1">
        <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Branch</p>
        <h1 className="rms-display m-0 text-4xl">{branch?.name ?? 'Select a branch'}</h1>
        <p className="m-0 text-sm text-muted">
          {branch ? `${branch.code} · ${branch.timezone} · menu v${branch.menu_version}` : '—'}
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Menu items"
          value={items.data.length}
          hint={`${available} available on this branch`}
        />
        <Stat
          label="Branches"
          value={branches.data.length}
          hint={branches.data.map((b) => b.code).join(' · ')}
        />
        <Stat
          label="Tax / service"
          value={branch ? `${branch.tax_rate}% / ${branch.service_charge_rate}%` : '-'}
        />
        <Stat
          label="Today's sales"
          value={formatMoney(sales.data?.totals.revenue ?? '0.00')}
          hint={`${sales.data?.totals.orders ?? 0} orders · avg ${formatMoney(
            sales.data?.totals.avg_ticket ?? '0.00',
          )}`}
        />
        <Stat label="Live events" value={events} hint="since this screen opened" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Live floor</h2>
            <Badge tone="ok">
              {floor.data?.zones.flatMap((zone) => zone.tables).length ?? 0} tables
            </Badge>
          </div>
          {floor.isPending ? <Skeleton lines={2} /> : null}
          {floor.data ? (
            <div className="space-y-2">
              {floor.data.zones.map((zone) => (
                <div key={zone.id}>
                  <p className="m-0 text-xs uppercase text-muted">{zone.name}</p>
                  <div className="flex flex-wrap gap-1">
                    {zone.tables.map((table) => (
                      <span
                        key={table.id}
                        className="rounded border border-line px-2 py-1 text-xs"
                        data-status={table.status}
                        title={`${table.status}${table.open_order_id ? ' · order open' : ''}`}
                      >
                        {table.label}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </Card>

        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Kitchen snapshot</h2>
            <Badge tone={tickets.data && tickets.data.tickets.length > 0 ? 'warn' : 'ok'}>
              {tickets.data?.tickets.length ?? 0} open
            </Badge>
          </div>
          {tickets.isPending ? <Skeleton lines={2} /> : null}
          {tickets.data?.tickets.length === 0 ? (
            <p className="m-0 text-sm text-muted">No open tickets.</p>
          ) : (
            <ul className="m-0 list-none space-y-1 p-0 text-sm">
              {tickets.data?.tickets.slice(0, 8).map((ticket) => (
                <li key={ticket.order_id} className="flex items-center justify-between gap-2">
                  <span>
                    <span className="font-semibold">{ticket.order_no}</span>{' '}
                    <span className="text-xs text-muted">
                      {ticket.table_label} · {ticket.items.length} items
                    </span>
                  </span>
                  <TicketAge firedAt={ticket.fired_at} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <Card className="p-4">
          <h2 className="m-0 mb-3 text-sm uppercase tracking-[0.18em] text-muted">
            Menu by station
          </h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 8, right: 8, bottom: 8, left: -18 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--rms-line)" />
                <XAxis dataKey="station" stroke="var(--rms-muted)" fontSize={12} />
                <YAxis stroke="var(--rms-muted)" fontSize={12} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    background: 'var(--rms-surface)',
                    border: '1px solid var(--rms-line)',
                    borderRadius: 10,
                  }}
                />
                <Bar dataKey="count" fill="var(--rms-accent)" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="p-4">
          <h2 className="m-0 mb-3 text-sm uppercase tracking-[0.18em] text-muted">Branches</h2>
          <ul className="m-0 list-none space-y-2 p-0">
            {branches.data.map((entry) => (
              <li key={entry.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{entry.name}</span>
                <span className="text-muted">
                  {entry.is_active ? 'active' : 'paused'} · {entry.locale}
                </span>
              </li>
            ))}
          </ul>
          <p className="m-0 mt-4 text-xs text-muted">
            Prices are decimal strings on the wire; the UI never floats money. Example:{' '}
            {formatMoney(menu.data?.items[0]?.price ?? '0.00')}.
          </p>
        </Card>
      </div>
    </div>
  );
}
