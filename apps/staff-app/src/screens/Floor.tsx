import type { FloorResponse, FloorTable } from '@rms/shared-types';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Skeleton,
  problemText,
  useActiveBranch,
  useMirroredQuery,
  useOnline,
} from '@rms/ui-kit';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, outbox } from '../api.js';
import type { StaffSession } from '../auth.js';

const NEXT_STATUS = [
  { value: 'available', label: 'Available' },
  { value: 'occupied', label: 'Seated' },
  { value: 'dirty', label: 'Needs cleaning' },
  { value: 'blocked', label: 'Blocked' },
] as const;

export function FloorScreen({ session }: { session: StaffSession }): JSX.Element {
  const [branchId] = useActiveBranch(session.staff.branch_ids);
  const queryClient = useQueryClient();
  const online = useOnline();
  const [selected, setSelected] = useState<FloorTable | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // ADR-006: the last floor plan survives an offline cold reload.
  const floor = useMirroredQuery(`floor:${branchId}`, {
    queryKey: ['floor', branchId],
    queryFn: () => api.get<FloorResponse>(`/s/floor?branch_id=${branchId}`),
    enabled: Boolean(branchId),
    refetchInterval: online ? 30_000 : false,
  });

  const setStatus = async (status: string): Promise<void> => {
    if (!selected) return;
    const path = `/s/tables/${selected.id}?branch_id=${branchId}`;
    setMessage(null);
    try {
      if (!online) {
        await outbox.enqueue({
          method: 'PATCH',
          path,
          body: { status },
          label: `Table ${selected.label} → ${status}`,
        });
        setMessage('Offline — the table change will sync.');
      } else {
        await api.patch(path, { status });
        setMessage(`Table ${selected.label} → ${status}`);
      }
      setSelected(null);
      await queryClient.invalidateQueries({ queryKey: ['floor', branchId] });
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  if (floor.isPending) {
    return (
      <div className="staff-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (floor.isError || !floor.data) {
    return (
      <div className="staff-shell pt-6">
        <ErrorState message="Floor plan unavailable." onRetry={() => void floor.refetch()} />
      </div>
    );
  }

  return (
    <div className="staff-shell space-y-5 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="rms-display m-0 text-3xl">Floor</h1>
        <Badge tone={online ? 'ok' : 'danger'}>{online ? 'live' : 'offline'}</Badge>
      </div>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      {floor.data.zones.map((zone) => (
        <section key={zone.id} className="space-y-2">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">{zone.name}</h2>
          <div className="table-grid">
            {zone.tables.map((table) => (
              <button
                key={table.id}
                type="button"
                className="table-card"
                data-status={table.status}
                data-selected={selected?.id === table.id}
                onClick={() => setSelected(table)}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="rms-display text-lg">{table.label}</span>
                  <span className="text-xs text-muted">{table.seats}p</span>
                </span>
                <span className="text-xs uppercase tracking-wide">{table.status}</span>
                {table.open_order_id ? (
                  <span className="text-[0.7rem] text-accent">order open</span>
                ) : null}
              </button>
            ))}
          </div>
        </section>
      ))}

      {selected ? (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="rms-display m-0 text-xl">Table {selected.label}</p>
              <p className="m-0 text-xs uppercase tracking-wide text-muted">{selected.status}</p>
            </div>
            <Button variant="ghost" onClick={() => setSelected(null)}>
              Close
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {NEXT_STATUS.filter((status) => status.value !== selected.status).map((status) => (
              <Button
                key={status.value}
                variant="ghost"
                onClick={() => void setStatus(status.value)}
              >
                {status.label}
              </Button>
            ))}
          </div>
          {selected.open_order_id ? (
            <p className="m-0 text-xs text-muted">
              Order {selected.open_order_id.slice(0, 8)} is open on this table.
            </p>
          ) : null}
        </Card>
      ) : null}

      <p className="m-0 text-xs text-muted">
        {session.staff.full_name} · {session.staff.role_keys.join(', ')}
      </p>
    </div>
  );
}
