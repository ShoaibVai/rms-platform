import type { CloseShiftResponse, Shift } from '@rms/shared-types';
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
  useActiveBranch,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';
import type { StaffSession } from '../auth.js';

export function ShiftScreen({ session }: { session: StaffSession }): JSX.Element {
  const [branchId] = useActiveBranch(session.staff.branch_ids);
  const queryClient = useQueryClient();
  const [counted, setCounted] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const shift = useQuery({
    queryKey: ['shift', branchId],
    queryFn: () => api.get<Shift | null>(`/s/shifts/current?branch_id=${branchId}`),
    enabled: Boolean(branchId),
  });
  const timeclock = useQuery({
    queryKey: ['timeclock-self', branchId],
    queryFn: () =>
      api.get<{ entry_id: string; clock_in: string } | null>(`/s/timeclock?branch_id=${branchId}`),
    enabled: Boolean(branchId),
  });

  if (shift.isPending) {
    return (
      <div className="staff-shell space-y-4 pt-6">
        <Skeleton lines={3} />
      </div>
    );
  }
  if (shift.isError) {
    return (
      <div className="staff-shell pt-6">
        <ErrorState message="Shift unavailable." onRetry={() => void shift.refetch()} />
      </div>
    );
  }

  const closeShift = async (): Promise<void> => {
    const current = shift.data;
    if (!current) return;
    setMessage(null);
    try {
      const result = await api.post<CloseShiftResponse>(
        `/s/shifts/${current.id}/close?branch_id=${branchId}`,
        {
          counted_cash: counted || '0.00',
        },
      );
      setMessage(`Closed. Variance ${formatMoney(result.variance, { currency: 'BDT' })}.`);
      await queryClient.invalidateQueries({ queryKey: ['shift', branchId] });
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  return (
    <div className="staff-shell space-y-4 pt-4">
      <h1 className="rms-display m-0 text-3xl">Shift & cash</h1>
      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <p className="m-0 font-semibold">Time clock</p>
          <p className="m-0 text-xs text-muted">
            {timeclock.data
              ? `Clocked in since ${new Date(timeclock.data.clock_in).toLocaleTimeString()}`
              : 'Not clocked in'}
          </p>
        </div>
        <Button
          variant={timeclock.data ? 'danger' : 'primary'}
          onClick={() => {
            setMessage(null);
            void api
              .post(`/s/timeclock?branch_id=${branchId}`, {
                action: timeclock.data ? 'out' : 'in',
              })
              .then(() => queryClient.invalidateQueries({ queryKey: ['timeclock-self', branchId] }))
              .catch((caught: unknown) => setMessage(problemText(caught)));
          }}
        >
          {timeclock.data ? 'Clock out' : 'Clock in'}
        </Button>
      </Card>

      {!shift.data ? (
        <EmptyState
          title="No open shift"
          hint="A shift opens with the first cash drawer session of the day."
        />
      ) : (
        <Card className="space-y-4 p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="m-0 font-semibold">Open shift</p>
              <p className="m-0 text-xs text-muted">
                since {new Date(shift.data.opened_at).toLocaleString()}
              </p>
            </div>
            <Badge tone="ok">{shift.data.status}</Badge>
          </div>
          <dl className="m-0 grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-muted">Opening float</dt>
              <dd className="m-0 font-semibold">{formatMoney(shift.data.opening_float)}</dd>
            </div>
            <div>
              <dt className="text-muted">Expected cash</dt>
              <dd className="m-0 font-semibold">
                {shift.data.expected_cash ? formatMoney(shift.data.expected_cash) : '—'}
              </dd>
            </div>
          </dl>
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void closeShift();
            }}
          >
            <div className="flex-1">
              <Field label="Counted cash">
                <input
                  className="rms-input"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={counted}
                  onChange={(event) => setCounted(event.target.value)}
                />
              </Field>
            </div>
            <Button type="submit">Close shift</Button>
          </form>
        </Card>
      )}
    </div>
  );
}
