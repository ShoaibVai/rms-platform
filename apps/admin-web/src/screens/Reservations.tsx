import type { FloorResponse } from '@rms/shared-types';
import { Badge, Button, Card, ErrorState, Field, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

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
  status: 'pending' | 'confirmed' | 'seated' | 'no_show' | 'cancelled';
  source: string;
}

const STATUS_TONE: Record<ReservationRow['status'], 'neutral' | 'ok' | 'warn' | 'danger'> = {
  pending: 'warn',
  confirmed: 'ok',
  seated: 'ok',
  no_show: 'danger',
  cancelled: 'neutral',
};

function today(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

/** MGT-05 / SCR-12: reservation book, status transitions and double-booking errors. */
export function ReservationsScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [date, setDate] = useState(today);
  const [partySize, setPartySize] = useState(2);
  const [slot, setSlot] = useState(`${today()}T19:00`);
  const [tableId, setTableId] = useState('');
  const [source, setSource] = useState<'phone' | 'whatsapp' | 'walk_in' | 'qr'>('phone');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const list = useQuery({
    queryKey: ['reservations', branchId, date],
    queryFn: () =>
      api.get<{ reservations: ReservationRow[] }>(
        `/a/branches/${branchId}/reservations?date=${date}`,
      ),
    enabled: Boolean(branchId),
  });
  const floor = useQuery({
    queryKey: ['floor', branchId],
    queryFn: () => api.get<FloorResponse>(`/s/floor?branch_id=${branchId}`),
    enabled: Boolean(branchId),
  });

  const tables = floor.data?.zones.flatMap((zone) => zone.tables) ?? [];

  if (list.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (list.isError || !list.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Reservations unavailable." onRetry={() => void list.refetch()} />
      </div>
    );
  }

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['reservations', branchId] });
  };

  const create = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/a/branches/${branchId}/reservations`, {
        party_size: partySize,
        slot: new Date(slot).toISOString(),
        source,
        ...(tableId ? { table_id: tableId } : {}),
      });
      setMessage('Reservation created.');
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (
    reservation: ReservationRow,
    status: ReservationRow['status'],
  ): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await api.patch(`/a/branches/${branchId}/reservations/${reservation.id}`, { status });
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-shell space-y-6 pt-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Reservations</p>
          <h1 className="rms-display m-0 text-4xl">Book & floor</h1>
          <p className="m-0 text-sm text-muted">
            {list.data.reservations.length} bookings · double-booking is blocked at the table+slot
            level
          </p>
        </div>
        <Field label="Date">
          <input
            className="rms-input"
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </Field>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <Card className="space-y-4 p-4">
        <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">New reservation</h2>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Party size">
            <input
              className="rms-input"
              type="number"
              min={1}
              value={partySize}
              onChange={(event) => setPartySize(Math.max(1, Number(event.target.value) || 1))}
            />
          </Field>
          <Field label="Slot">
            <input
              className="rms-input"
              type="datetime-local"
              value={slot}
              onChange={(event) => setSlot(event.target.value)}
            />
          </Field>
          <Field label="Table (optional)">
            <select
              className="rms-select"
              value={tableId}
              onChange={(event) => setTableId(event.target.value)}
            >
              <option value="">Any table</option>
              {tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.label} · {table.seats}p
                </option>
              ))}
            </select>
          </Field>
          <Field label="Source">
            <select
              className="rms-select"
              value={source}
              onChange={(event) => setSource(event.target.value as typeof source)}
            >
              <option value="phone">Phone</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="walk_in">Walk-in</option>
              <option value="qr">QR</option>
            </select>
          </Field>
        </div>
        <Button disabled={busy} onClick={() => void create()}>
          {busy ? 'Saving.' : 'Add reservation'}
        </Button>
      </Card>

      {list.data.reservations.length === 0 ? (
        <Card className="p-4 text-sm text-muted">No reservations for this date.</Card>
      ) : (
        <div className="space-y-3">
          {list.data.reservations.map((reservation) => (
            <Card key={reservation.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-[10rem]">
                <p className="m-0 font-semibold">
                  {new Date(reservation.slot).toLocaleTimeString('en', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  · {reservation.party_size} guests
                </p>
                <p className="m-0 text-xs text-muted">
                  {reservation.table_label ?? 'No table'} · {reservation.source}
                  {reservation.guest_name ? ` · ${reservation.guest_name}` : ''}
                  {reservation.guest_phone ? ` · ${reservation.guest_phone}` : ''}
                </p>
              </div>
              <Badge tone={STATUS_TONE[reservation.status]}>
                {reservation.status.replaceAll('_', ' ')}
              </Badge>
              <div className="ml-auto flex flex-wrap gap-1">
                {reservation.status !== 'confirmed' && reservation.status !== 'seated' ? (
                  <Button variant="ghost" onClick={() => void setStatus(reservation, 'confirmed')}>
                    Confirm
                  </Button>
                ) : null}
                {reservation.status !== 'seated' ? (
                  <Button variant="ghost" onClick={() => void setStatus(reservation, 'seated')}>
                    Seat
                  </Button>
                ) : null}
                {reservation.status !== 'no_show' ? (
                  <Button variant="ghost" onClick={() => void setStatus(reservation, 'no_show')}>
                    No-show
                  </Button>
                ) : null}
                {reservation.status !== 'cancelled' ? (
                  <Button variant="danger" onClick={() => void setStatus(reservation, 'cancelled')}>
                    Cancel
                  </Button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

export type { ReservationRow };
