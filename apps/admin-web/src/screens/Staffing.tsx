import { Badge, Button, Card, ErrorState, Field, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

interface Staff {
  id: string;
  full_name: string;
  roles: Array<{ id: string; key: string }>;
}
interface ScheduleRow {
  id: string;
  staff_id: string;
  staff_name: string;
  work_date: string;
  start_at: string;
  end_at: string;
  role: string | null;
}
interface TimeclockRow {
  id: string;
  staff_id: string;
  staff_name: string;
  clock_in: string;
  clock_out: string | null;
  hours: number;
}
interface PayrollPreview {
  rows: Array<{
    staff_id: string;
    staff_name: string;
    hours: number;
    shifts: number;
    tips: string;
  }>;
  totals: { hours: number; tips: string };
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function mondayOf(date: Date): Date {
  const copy = new Date(date);
  const day = copy.getUTCDay();
  copy.setUTCDate(copy.getUTCDate() - ((day + 6) % 7));
  copy.setUTCHours(0, 0, 0, 0);
  return copy;
}

/** MGT-06/07 / SCR-14: weekly schedule, time clock and payroll preview. */
export function StaffingScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [weekStart, setWeekStart] = useState(() => isoDay(mondayOf(new Date())));
  const [entries, setEntries] = useState<ScheduleRow[]>([]);
  const [staffId, setStaffId] = useState('');
  const [workDate, setWorkDate] = useState(weekStart);
  const [startAt, setStartAt] = useState('17:00');
  const [endAt, setEndAt] = useState('23:00');
  const [clockDate, setClockDate] = useState(weekStart);
  const [payFrom, setPayFrom] = useState(weekStart);
  const [payTo, setPayTo] = useState(weekStart);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const to = useMemo(() => {
    const start = new Date(`${weekStart}T00:00:00.000Z`);
    start.setUTCDate(start.getUTCDate() + 6);
    return isoDay(start);
  }, [weekStart]);

  const staff = useQuery({
    queryKey: ['staff'],
    queryFn: () => api.get<{ staff: Staff[] }>('/a/staff'),
  });
  const schedule = useQuery({
    queryKey: ['schedule', branchId, weekStart, to],
    queryFn: () =>
      api.get<{ schedule: ScheduleRow[] }>(
        `/a/branches/${branchId}/schedule?from=${weekStart}&to=${to}`,
      ),
    enabled: Boolean(branchId),
  });
  const timeclock = useQuery({
    queryKey: ['timeclock', branchId, clockDate],
    queryFn: () =>
      api.get<{ entries: TimeclockRow[] }>(`/a/branches/${branchId}/timeclock?date=${clockDate}`),
    enabled: Boolean(branchId),
  });
  const payroll = useQuery({
    queryKey: ['payroll', branchId, payFrom, payTo],
    queryFn: () =>
      api.get<PayrollPreview>(
        `/a/branches/${branchId}/payroll/preview?from=${payFrom}&to=${payTo}`,
      ),
    enabled: Boolean(branchId),
  });

  const loaded = useMemo(() => schedule.data?.schedule ?? [], [schedule.data]);
  const shown = entries.length > 0 ? entries : loaded;
  const days = useMemo(() => {
    const start = new Date(`${weekStart}T00:00:00.000Z`);
    return Array.from({ length: 7 }, (_, index) => {
      const day = new Date(start);
      day.setUTCDate(day.getUTCDate() + index);
      return isoDay(day);
    });
  }, [weekStart]);

  if (schedule.isPending || staff.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (schedule.isError) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Staffing unavailable." onRetry={() => void schedule.refetch()} />
      </div>
    );
  }

  const addEntry = (): void => {
    const member = staff.data?.staff.find((row) => row.id === staffId);
    if (!member) {
      setMessage('Pick a staff member.');
      return;
    }
    setEntries([
      ...shown,
      {
        id: `draft-${crypto.randomUUID()}`,
        staff_id: member.id,
        staff_name: member.full_name,
        work_date: workDate,
        start_at: startAt,
        end_at: endAt,
        role: member.roles[0]?.key ?? null,
      },
    ]);
    setMessage(null);
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await api.put(`/a/branches/${branchId}/schedule`, {
        from: weekStart,
        to,
        entries: shown.map((entry) => ({
          staff_id: entry.staff_id,
          work_date: entry.work_date,
          start_at: entry.start_at,
          end_at: entry.end_at,
        })),
      });
      setEntries([]);
      setMessage('Schedule saved.');
      await queryClient.invalidateQueries({ queryKey: ['schedule', branchId] });
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const downloadPayroll = (): void => {
    if (!payroll.data) return;
    const rows = [
      'staff,hours,shifts,tips',
      ...payroll.data.rows.map(
        (row) => `"${row.staff_name}",${row.hours},${row.shifts},${row.tips}`,
      ),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `payroll-${payFrom}-${payTo}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="admin-shell space-y-5 pt-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Staffing</p>
          <h1 className="rms-display m-0 text-4xl">Schedule & payroll</h1>
          <p className="m-0 text-sm text-muted">
            Week of {weekStart} · {shown.length} shifts planned
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Week start">
            <input
              className="rms-input"
              type="date"
              value={weekStart}
              onChange={(event) => {
                setWeekStart(event.target.value);
                setWorkDate(event.target.value);
              }}
            />
          </Field>
          <Button disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving.' : 'Save week'}
          </Button>
        </div>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Staff">
            <select
              className="rms-select"
              value={staffId}
              onChange={(event) => setStaffId(event.target.value)}
            >
              <option value="">Choose…</option>
              {staff.data?.staff.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.full_name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Day">
            <input
              className="rms-input"
              type="date"
              value={workDate}
              onChange={(event) => setWorkDate(event.target.value)}
            />
          </Field>
          <Field label="Start">
            <input
              className="rms-input"
              type="time"
              value={startAt}
              onChange={(event) => setStartAt(event.target.value)}
            />
          </Field>
          <Field label="End">
            <input
              className="rms-input"
              type="time"
              value={endAt}
              onChange={(event) => setEndAt(event.target.value)}
            />
          </Field>
          <Button variant="ghost" onClick={addEntry}>
            Add shift
          </Button>
        </div>

        <div className="grid gap-2 md:grid-cols-7">
          {days.map((day) => (
            <div key={day} className="rounded-lg border border-line p-2">
              <p className="m-0 mb-1 text-xs font-semibold uppercase text-muted">
                {new Date(`${day}T00:00:00.000Z`).toLocaleDateString('en', {
                  weekday: 'short',
                  day: 'numeric',
                })}
              </p>
              <div className="space-y-1">
                {shown
                  .filter((entry) => entry.work_date === day)
                  .map((entry) => (
                    <div key={entry.id} className="rounded bg-[var(--rms-bg)] p-1 text-[0.7rem]">
                      <p className="m-0 font-semibold">{entry.staff_name}</p>
                      <p className="m-0 text-muted">
                        {entry.start_at}–{entry.end_at}
                      </p>
                      <button
                        type="button"
                        className="text-danger underline"
                        onClick={() => setEntries(shown.filter((row) => row.id !== entry.id))}
                      >
                        remove
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Time clock</h2>
            <Field label="Day">
              <input
                className="rms-input"
                type="date"
                value={clockDate}
                onChange={(event) => setClockDate(event.target.value)}
              />
            </Field>
          </div>
          {timeclock.isPending ? <Skeleton lines={2} /> : null}
          {timeclock.data?.entries.length === 0 ? (
            <p className="m-0 text-sm text-muted">No clock-ins for this day.</p>
          ) : (
            <ul className="m-0 list-none space-y-1 p-0 text-sm">
              {timeclock.data?.entries.map((entry) => (
                <li key={entry.id} className="flex justify-between gap-2">
                  <span>
                    {entry.staff_name}{' '}
                    <span className="text-xs text-muted">
                      {new Date(entry.clock_in).toLocaleTimeString()} →{' '}
                      {entry.clock_out ? new Date(entry.clock_out).toLocaleTimeString() : 'open'}
                    </span>
                  </span>
                  <span>{entry.hours.toFixed(2)} h</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Payroll preview</h2>
            <div className="flex gap-2">
              <Field label="From">
                <input
                  className="rms-input"
                  type="date"
                  value={payFrom}
                  onChange={(event) => setPayFrom(event.target.value)}
                />
              </Field>
              <Field label="To">
                <input
                  className="rms-input"
                  type="date"
                  value={payTo}
                  onChange={(event) => setPayTo(event.target.value)}
                />
              </Field>
            </div>
          </div>
          {payroll.isPending ? <Skeleton lines={2} /> : null}
          {payroll.data ? (
            <>
              <ul className="m-0 list-none space-y-1 p-0 text-sm">
                {payroll.data.rows.map((row) => (
                  <li key={row.staff_id} className="flex justify-between gap-2">
                    <span>
                      {row.staff_name}{' '}
                      <span className="text-xs text-muted">
                        {row.shifts} shifts · {row.hours} h
                      </span>
                    </span>
                    <span>tips {row.tips}</span>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between text-sm font-semibold">
                <span>Total</span>
                <span>
                  {payroll.data.totals.hours} h · tips {payroll.data.totals.tips}
                </span>
              </div>
              <Button variant="ghost" onClick={downloadPayroll}>
                Download CSV
              </Button>
              <Badge tone="warn">wage rates are not stored yet</Badge>
            </>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
