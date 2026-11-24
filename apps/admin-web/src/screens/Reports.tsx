import type { SalesReportResponse, VoiceFunnelResponse } from '@rms/shared-types';
import { Badge, Button, Card, ErrorState, Field, Skeleton, Stat, formatMoney } from '@rms/ui-kit';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

function today(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

/** MGT-09/17/18 / SCR-15 / UI-29/UI-36: sales, busy-hour heatmap and voice funnel. */
export function ReportsScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const [date, setDate] = useState(today);
  const [by, setBy] = useState<'item' | 'hour' | 'station'>('item');

  const sales = useQuery({
    queryKey: ['reports-sales', branchId, date, by],
    queryFn: () =>
      api.get<SalesReportResponse>(`/a/branches/${branchId}/reports/sales?by=${by}&date=${date}`),
    enabled: Boolean(branchId),
  });
  const funnel = useQuery({
    queryKey: ['reports-voice', branchId, date],
    queryFn: () =>
      api.get<VoiceFunnelResponse>(`/a/branches/${branchId}/reports/voice-funnel?date=${date}`),
    enabled: Boolean(branchId),
  });
  const insights = useQuery({
    queryKey: ['reports-insights', branchId, date],
    queryFn: () =>
      api.get<{
        insights: Array<{
          id: string;
          title: string;
          detail: string;
          severity: 'info' | 'warn' | 'critical';
        }>;
      }>(`/a/branches/${branchId}/reports/insights?date=${date}`),
    enabled: Boolean(branchId),
  });

  if (sales.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (sales.isError || !sales.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Reports unavailable." onRetry={() => void sales.refetch()} />
      </div>
    );
  }

  const chart = sales.data.rows.map((row) => ({
    label: row.label,
    revenue: Number(row.revenue),
    orders: row.orders,
  }));
  const maxHourRevenue = Math.max(1, ...chart.map((row) => row.revenue));

  const downloadCsv = (): void => {
    const lines = [
      'group,orders,covers,revenue,avg_ticket',
      ...sales.data.rows.map(
        (row) => `"${row.label}",${row.orders},${row.covers},${row.revenue},${row.avg_ticket}`,
      ),
      `total,${sales.data.totals.orders},${sales.data.totals.covers},${sales.data.totals.revenue},${sales.data.totals.avg_ticket}`,
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `sales-${by}-${date}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="admin-shell space-y-6 pt-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Reports</p>
          <h1 className="rms-display m-0 text-4xl">Sales & voice</h1>
          <p className="m-0 text-sm text-muted">
            {sales.data.totals.orders} closed orders · {sales.data.totals.covers} covers
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Date">
            <input
              className="rms-input"
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </Field>
          <div className="flex gap-1" role="group" aria-label="Group sales by">
            {(['item', 'hour', 'station'] as const).map((value) => (
              <button
                key={value}
                type="button"
                className="rms-chip"
                aria-pressed={by === value}
                onClick={() => setBy(value)}
              >
                {value}
              </button>
            ))}
          </div>
          <Button variant="ghost" onClick={downloadCsv}>
            Export CSV
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Revenue" value={formatMoney(sales.data.totals.revenue)} />
        <Stat label="Orders" value={sales.data.totals.orders} />
        <Stat label="Avg ticket" value={formatMoney(sales.data.totals.avg_ticket)} />
        <Stat
          label="Voice converted"
          value={funnel.data ? `${funnel.data.converted}/${funnel.data.sessions}` : '-'}
          hint={funnel.data ? `${funnel.data.handoff} handoffs` : undefined}
        />
      </div>

      <Card className="p-4">
        <h2 className="m-0 mb-3 text-sm uppercase tracking-[0.18em] text-muted">Revenue by {by}</h2>
        {chart.length === 0 ? (
          <p className="m-0 text-sm text-muted">No closed orders for this date.</p>
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 8, right: 8, bottom: 8, left: -12 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--rms-line)" />
                <XAxis dataKey="label" stroke="var(--rms-muted)" fontSize={12} />
                <YAxis stroke="var(--rms-muted)" fontSize={12} />
                <Tooltip
                  contentStyle={{
                    background: 'var(--rms-surface)',
                    border: '1px solid var(--rms-line)',
                    borderRadius: 10,
                  }}
                />
                <Bar dataKey="revenue" fill="var(--rms-accent)" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      {by === 'hour' ? (
        <Card className="space-y-2 p-4">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Busy-hour heatmap</h2>
          <div className="grid grid-cols-12 gap-1">
            {Array.from({ length: 24 }, (_, hour) => {
              const key = `${String(hour).padStart(2, '0')}:00`;
              const row = sales.data.rows.find((entry) => entry.key === key);
              const intensity = row ? Number(row.revenue) / maxHourRevenue : 0;
              return (
                <div
                  key={key}
                  className="rounded p-1 text-center text-[0.6rem]"
                  style={{
                    backgroundColor: `rgb(232 176 75 / ${Math.max(0.06, intensity)})`,
                  }}
                  title={row ? `${key} · ${formatMoney(row.revenue)}` : `${key} · no sales`}
                >
                  {hour}
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      <Card className="overflow-x-auto p-0">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Label</th>
              <th>Orders</th>
              <th>Covers</th>
              <th>Revenue</th>
              <th>Avg ticket</th>
            </tr>
          </thead>
          <tbody>
            {sales.data.rows.map((row) => (
              <tr key={row.key}>
                <td className="font-medium">{row.label}</td>
                <td>{row.orders}</td>
                <td>{row.covers}</td>
                <td>{formatMoney(row.revenue)}</td>
                <td>{formatMoney(row.avg_ticket)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">AI insights</h2>
          <Badge tone="neutral">MGT-14</Badge>
        </div>
        {insights.isPending ? <Skeleton lines={2} /> : null}
        <div className="grid gap-2 sm:grid-cols-2">
          {insights.data?.insights.map((insight) => (
            <div
              key={insight.id}
              className="rounded-lg border border-line p-3"
              data-severity={insight.severity}
            >
              <p className="m-0 text-sm font-semibold">{insight.title}</p>
              <p className="m-0 text-xs text-muted">{insight.detail}</p>
            </div>
          ))}
        </div>
      </Card>

      <Card className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Voice funnel</h2>
          <Badge tone="neutral">UI-36</Badge>
        </div>
        {funnel.isPending ? <Skeleton lines={2} /> : null}
        {funnel.data ? (
          <div className="grid gap-3 sm:grid-cols-5">
            <Stat label="Sessions" value={funnel.data.sessions} />
            <Stat label="Converted" value={funnel.data.converted} />
            <Stat label="Handoff" value={funnel.data.handoff} />
            <Stat label="Abandoned" value={funnel.data.abandoned} />
            <Stat
              label="Avg turns"
              value={funnel.data.avg_turns}
              hint={`${funnel.data.avg_latency_ms} ms avg`}
            />
          </div>
        ) : null}
      </Card>
    </div>
  );
}
