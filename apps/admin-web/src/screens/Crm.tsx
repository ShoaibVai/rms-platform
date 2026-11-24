import type { GuestProfile } from '@rms/shared-types';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Skeleton,
  formatMoney,
  problemText,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';

interface GuestDetail {
  guest: GuestProfile;
  orders: Array<{
    id: string;
    order_no: string;
    status: string;
    total: string;
    placed_at: string | null;
  }>;
  transactions: Array<{ id: string; delta: number; reason: string; created_at: string }>;
}

const SEGMENTS = ['', 'new', 'regular', 'lapsed', 'vip'] as const;

/** MGT-11/12 / SCR-16 / UI-37: guest profiles, spend history, segments and loyalty. */
export function CrmScreen(): JSX.Element {
  const queryClient = useQueryClient();
  const [segment, setSegment] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('Goodwill');
  const [message, setMessage] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['guests', segment],
    queryFn: () =>
      api.get<{ data: GuestProfile[]; next_cursor: string | null }>(
        `/a/guests?limit=50${segment ? `&segment=${segment}` : ''}`,
      ),
  });
  const detail = useQuery({
    queryKey: ['guest', selected],
    queryFn: () => api.get<GuestDetail>(`/a/guests/${selected}`),
    enabled: Boolean(selected),
  });

  if (list.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (list.isError || !list.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Guests unavailable." onRetry={() => void list.refetch()} />
      </div>
    );
  }

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['guests'] });
    if (selected) await queryClient.invalidateQueries({ queryKey: ['guest', selected] });
  };

  const saveNotes = async (): Promise<void> => {
    if (!selected) return;
    setMessage(null);
    try {
      await api.patch(`/a/guests/${selected}`, { notes: notes.trim() || null });
      setMessage('Guest notes saved.');
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  const adjust = async (): Promise<void> => {
    if (!selected) return;
    setMessage(null);
    try {
      await api.post(`/a/guests/${selected}/loyalty`, {
        delta: Number(points) || 0,
        reason: reason.trim() || 'Manual adjustment',
      });
      setPoints('');
      setMessage('Loyalty points updated.');
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  return (
    <div className="admin-shell space-y-5 pt-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">CRM</p>
          <h1 className="rms-display m-0 text-4xl">Guests & loyalty</h1>
          <p className="m-0 text-sm text-muted">
            {list.data.data.length} profiles · segmentation is automatic from visits and spend
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Segment filter">
          {SEGMENTS.map((value) => (
            <button
              key={value || 'all'}
              type="button"
              className="rms-chip"
              aria-pressed={segment === value}
              onClick={() => setSegment(value)}
            >
              {value || 'all'}
            </button>
          ))}
        </div>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
        <Card className="overflow-x-auto p-0">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Guest</th>
                <th>Segment</th>
                <th>Visits</th>
                <th>Spend</th>
                <th>Loyalty</th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((guest) => (
                <tr
                  key={guest.id}
                  className={selected === guest.id ? 'bg-[var(--rms-surface)]' : undefined}
                  onClick={() => {
                    setSelected(guest.id);
                    setNotes(guest.notes ?? '');
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  <td>
                    <p className="m-0 font-medium">
                      {guest.full_name ?? guest.phone ?? guest.email ?? 'Guest'}
                    </p>
                    <p className="m-0 text-xs text-muted">
                      {guest.phone ?? guest.email ?? guest.id.slice(0, 8)}
                    </p>
                  </td>
                  <td>
                    <Badge tone={guest.segment === 'vip' ? 'ok' : 'neutral'}>{guest.segment}</Badge>
                  </td>
                  <td>{guest.total_visits}</td>
                  <td>{formatMoney(guest.total_spend)}</td>
                  <td>{guest.loyalty ? `${guest.loyalty.points} · ${guest.loyalty.tier}` : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <div className="space-y-4">
          {!selected ? (
            <EmptyState title="Pick a guest" hint="Spend history, notes and loyalty live here." />
          ) : detail.isPending ? (
            <Skeleton lines={5} />
          ) : detail.isError || !detail.data ? (
            <ErrorState
              message="Guest profile unavailable."
              onRetry={() => void detail.refetch()}
            />
          ) : (
            <>
              <Card className="space-y-3 p-4">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="m-0 font-semibold">
                      {detail.data.guest.full_name ?? detail.data.guest.phone ?? 'Guest'}
                    </p>
                    <p className="m-0 text-xs text-muted">
                      {detail.data.guest.email ?? '-'} · {detail.data.guest.segment}
                    </p>
                  </div>
                  {detail.data.guest.loyalty ? (
                    <Badge tone="ok">
                      {detail.data.guest.loyalty.points} pts · {detail.data.guest.loyalty.tier}
                    </Badge>
                  ) : (
                    <Badge>no loyalty</Badge>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div>
                    <p className="m-0 text-xs text-muted">Visits</p>
                    <p className="m-0 font-semibold">{detail.data.guest.total_visits}</p>
                  </div>
                  <div>
                    <p className="m-0 text-xs text-muted">Spend</p>
                    <p className="m-0 font-semibold">
                      {formatMoney(detail.data.guest.total_spend)}
                    </p>
                  </div>
                  <div>
                    <p className="m-0 text-xs text-muted">Last visit</p>
                    <p className="m-0 font-semibold">
                      {detail.data.guest.last_visit_at
                        ? new Date(detail.data.guest.last_visit_at).toLocaleDateString()
                        : '-'}
                    </p>
                  </div>
                </div>
                <Field label="Notes">
                  <textarea
                    className="rms-textarea"
                    rows={3}
                    maxLength={2_000}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                  />
                </Field>
                <Button variant="ghost" onClick={() => void saveNotes()}>
                  Save notes
                </Button>
              </Card>

              <Card className="space-y-3 p-4">
                <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Loyalty</h2>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Points (+/-)">
                    <input
                      className="rms-input"
                      type="number"
                      value={points}
                      placeholder="e.g. 50"
                      onChange={(event) => setPoints(event.target.value)}
                    />
                  </Field>
                  <Field label="Reason">
                    <input
                      className="rms-input"
                      value={reason}
                      maxLength={300}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </Field>
                </div>
                <Button disabled={points.trim() === ''} onClick={() => void adjust()}>
                  Apply points
                </Button>
                <ul className="m-0 list-none space-y-1 p-0 text-xs">
                  {detail.data.transactions.map((transaction) => (
                    <li key={transaction.id} className="flex justify-between gap-2">
                      <span>
                        {transaction.delta > 0 ? '+' : ''}
                        {transaction.delta} · {transaction.reason}
                      </span>
                      <span className="text-muted">
                        {new Date(transaction.created_at).toLocaleDateString()}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>

              <Card className="space-y-2 p-4">
                <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">
                  Recent orders
                </h2>
                {detail.data.orders.length === 0 ? (
                  <p className="m-0 text-sm text-muted">No orders linked yet.</p>
                ) : (
                  <ul className="m-0 list-none space-y-1 p-0 text-sm">
                    {detail.data.orders.map((order) => (
                      <li key={order.id} className="flex justify-between gap-2">
                        <span>
                          {order.order_no} · {order.status}
                        </span>
                        <span>{formatMoney(order.total)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
