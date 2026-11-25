import type { InventoryLevel } from '@rms/shared-types';
import { Badge, Button, Card, ErrorState, Field, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';
import { PrintJobsPanel } from './PrintJobs.js';

interface MovementsResponse {
  movements: Array<{
    id: string;
    ingredient_id: string;
    name: string;
    delta: string;
    movement_type: string;
    reason: string | null;
    occurred_at: string;
  }>;
}

/** MGT-02 / SCR-13 / UI-33: stock levels, low-stock alerts, adjustments and waste. */
export function InventoryScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [lowOnly, setLowOnly] = useState(false);
  const [selected, setSelected] = useState<InventoryLevel | null>(null);
  const [delta, setDelta] = useState('');
  const [waste, setWaste] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const levels = useQuery({
    queryKey: ['inventory', branchId, lowOnly],
    queryFn: () =>
      api.get<{ levels: InventoryLevel[] }>(
        `/a/branches/${branchId}/inventory?low=${lowOnly ? 'true' : 'false'}`,
      ),
    enabled: Boolean(branchId),
  });
  const movements = useQuery({
    queryKey: ['inventory-movements', branchId],
    queryFn: () =>
      api.get<MovementsResponse>(`/a/branches/${branchId}/inventory/movements?limit=25`),
    enabled: Boolean(branchId),
  });

  if (levels.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (levels.isError || !levels.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Inventory unavailable." onRetry={() => void levels.refetch()} />
      </div>
    );
  }

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['inventory', branchId] });
    await queryClient.invalidateQueries({ queryKey: ['inventory-movements', branchId] });
  };

  const adjust = async (direction: 'adjust' | 'waste'): Promise<void> => {
    if (!selected) return;
    setBusy(true);
    setMessage(null);
    try {
      if (direction === 'adjust') {
        await api.post(`/a/branches/${branchId}/inventory/adjust`, {
          ingredient_id: selected.ingredient_id,
          delta: delta.trim(),
          reason: reason.trim() || 'Manual adjustment',
        });
      } else {
        await api.post(`/a/branches/${branchId}/inventory/waste`, {
          ingredient_id: selected.ingredient_id,
          qty: waste.trim(),
          reason: reason.trim() || 'Waste',
        });
      }
      setMessage(`${direction === 'adjust' ? 'Adjusted' : 'Recorded waste for'} ${selected.name}.`);
      setDelta('');
      setWaste('');
      setReason('');
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const lowCount = levels.data.levels.filter((level) => level.is_low).length;

  return (
    <div className="admin-shell space-y-6 pt-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Inventory</p>
          <h1 className="rms-display m-0 text-4xl">Stock & waste</h1>
          <p className="m-0 text-sm text-muted">
            {levels.data.levels.length} ingredients · {lowCount} below reorder level
          </p>
        </div>
        <Button
          variant={lowOnly ? 'primary' : 'ghost'}
          onClick={() => setLowOnly((value) => !value)}
        >
          {lowOnly ? 'Showing low stock' : 'Show low stock only'}
        </Button>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      {selected ? (
        <Card className="space-y-4 p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="m-0 font-semibold">
                {selected.name}{' '}
                <span className="text-xs text-muted">
                  {selected.qty_on_hand} {selected.unit} on hand
                </span>
              </p>
              <p className="m-0 text-xs text-muted">
                reorder at {selected.reorder_level} {selected.unit}
              </p>
            </div>
            <Button variant="ghost" onClick={() => setSelected(null)}>
              Close
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={`Adjust by (${selected.unit})`}>
              <input
                className="rms-input"
                value={delta}
                placeholder="e.g. 5.000 or -2.500"
                onChange={(event) => setDelta(event.target.value)}
              />
            </Field>
            <Field label={`Waste (${selected.unit})`}>
              <input
                className="rms-input"
                value={waste}
                placeholder="e.g. 1.000"
                onChange={(event) => setWaste(event.target.value)}
              />
            </Field>
            <Field label="Reason">
              <input
                className="rms-input"
                value={reason}
                maxLength={500}
                placeholder="Delivery, count, spoilage…"
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || delta.trim() === ''} onClick={() => void adjust('adjust')}>
              Apply adjustment
            </Button>
            <Button
              variant="danger"
              disabled={busy || waste.trim() === ''}
              onClick={() => void adjust('waste')}
            >
              Record waste
            </Button>
          </div>
        </Card>
      ) : null}

      <Card className="overflow-x-auto p-0">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Ingredient</th>
              <th>On hand</th>
              <th>Reorder</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {levels.data.levels.map((level) => (
              <tr key={level.ingredient_id}>
                <td className="font-medium">{level.name}</td>
                <td>
                  {level.qty_on_hand} {level.unit}
                </td>
                <td>
                  {level.reorder_level} {level.unit}
                </td>
                <td>
                  <Badge tone={level.is_low ? 'danger' : 'ok'}>{level.is_low ? 'low' : 'ok'}</Badge>
                </td>
                <td className="text-right">
                  <Button variant="ghost" onClick={() => setSelected(level)}>
                    Adjust
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="space-y-2 p-4">
        <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Recent movements</h2>
        {movements.isPending ? <Skeleton lines={3} /> : null}
        {movements.data?.movements.length === 0 ? (
          <p className="m-0 text-sm text-muted">No movements yet.</p>
        ) : null}
        <ul className="m-0 list-none space-y-1 p-0 text-sm">
          {movements.data?.movements.map((movement) => (
            <li key={movement.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-semibold">{movement.name}</span>{' '}
                <span className={movement.delta.startsWith('-') ? 'text-danger' : 'text-ok'}>
                  {movement.delta}
                </span>{' '}
                <span className="text-xs uppercase text-muted">{movement.movement_type}</span>
              </span>
              <span className="text-xs text-muted">
                {movement.reason ?? '-'} · {new Date(movement.occurred_at).toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      </Card>

      <PrintJobsPanel branchId={branchId} />
    </div>
  );
}
