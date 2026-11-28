import type { KdsTicket, KdsTicketsResponse, PrintJob, PrintJobsResponse } from '@rms/shared-types';
import {
  AllergyCallout,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Skeleton,
  TicketAge,
  createPrintJobClient,
  isPrintJobSettled,
  printJobStatusTone,
  problemText,
  useActiveBranch,
  useMirroredQuery,
  useOnline,
  useOutboxFlush,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api, outbox } from '../api.js';
import type { StaffSession } from '../auth.js';

const STATIONS = ['expo', 'grill', 'fry', 'cold'] as const;
type Station = (typeof STATIONS)[number];

/** OPS-09 / UI-25: the reprint endpoint returns a `print_jobs.id` to follow. */
const printClient = createPrintJobClient(api);

export function BoardScreen({ session }: { session: StaffSession }): JSX.Element {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [station, setStation] = useState<Station>('expo');
  const [bumped, setBumped] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [reprintStatus, setReprintStatus] = useState<Record<string, PrintJob['status']>>({});
  const [trackedJobs, setTrackedJobs] = useState<Record<string, string>>({});
  const [branchId] = useActiveBranch(session.staff.branch_ids);

  // ADR-006 §5: the open-ticket mirror keeps the board readable after a cold
  // offline reload; bumping still replays from the Dexie outbox.
  const tickets = useMirroredQuery(`tickets:${station}`, {
    queryKey: ['tickets', station],
    queryFn: () =>
      api.get<KdsTicketsResponse>(
        station === 'expo' ? '/s/kds/tickets' : `/s/kds/tickets?station=${station}`,
      ),
    refetchInterval: online ? 20_000 : false,
  });

  // The worker owns the queued → printed/partial/failed transition, so a reprint
  // polls the ledger briefly. A printer outage never blocks bumping.
  const printJobs = useQuery({
    queryKey: ['print-jobs', branchId],
    queryFn: () => printClient.list(branchId, 50),
    enabled: Boolean(branchId) && Object.keys(trackedJobs).length > 0,
    refetchInterval: (query) => {
      const data: PrintJobsResponse | undefined = query.state.data;
      const unsettled = Object.values(trackedJobs).some((jobId) => {
        const job = data?.jobs.find((candidate) => candidate.id === jobId);
        return !job || !isPrintJobSettled(job);
      });
      return unsettled ? 2_500 : false;
    },
  });

  useEffect(() => {
    const data = printJobs.data;
    if (!data) return;
    setReprintStatus((current) => {
      let changed = false;
      const next = { ...current };
      for (const [orderId, jobId] of Object.entries(trackedJobs)) {
        const job = data.jobs.find((candidate) => candidate.id === jobId);
        if (job && next[orderId] !== job.status) {
          next[orderId] = job.status;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [printJobs.data, trackedJobs]);

  // Clear the optimistic "pending sync" marks only for writes the server accepted.
  useOutboxFlush(outbox, (result) => {
    const settled = [...result.accepted, ...result.rejected];
    if (settled.length === 0) return;
    setBumped((current) => {
      const next = new Set(current);
      for (const entry of settled) {
        const match = /\/lines\/([0-9a-f-]+)\/bump/.exec(entry.write.path);
        if (match?.[1]) next.delete(match[1]);
      }
      return next;
    });
    void queryClient.invalidateQueries({ queryKey: ['tickets'] });
  });

  const bump = async (lineId: string): Promise<void> => {
    setMessage(null);
    setBumped((current) => new Set(current).add(lineId));
    try {
      if (!online) {
        await outbox.enqueue({
          method: 'POST',
          path: `/s/kds/lines/${lineId}/bump`,
          label: 'Bump line',
        });
        setMessage('Offline - bump queued and will replay.');
      } else {
        await api.post(`/s/kds/lines/${lineId}/bump`);
      }
      await queryClient.invalidateQueries({ queryKey: ['tickets'] });
    } catch (caught) {
      setBumped((current) => {
        const next = new Set(current);
        next.delete(lineId);
        return next;
      });
      setMessage(problemText(caught));
    }
  };

  const recall = async (ticket: KdsTicket, lineId: string): Promise<void> => {
    setMessage(null);
    try {
      await api.post(`/s/kds/tickets/${ticket.order_id}/recall`, { line_ids: [lineId] });
      setMessage(`Recalled ${ticket.order_no}.`);
      await queryClient.invalidateQueries({ queryKey: ['tickets'] });
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  const reprintTicket = async (ticket: KdsTicket): Promise<void> => {
    setMessage(null);
    try {
      const result = await printClient.reprint(ticket.order_id);
      setTrackedJobs((current) => ({ ...current, [ticket.order_id]: result.print_job_id }));
      setReprintStatus((current) => ({ ...current, [ticket.order_id]: 'queued' }));
      setMessage(`Reprint queued · ${ticket.order_no} · job ${result.print_job_id.slice(0, 8)}`);
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  const bumpAll = async (ticket: KdsTicket): Promise<void> => {
    const pending = ticket.items.filter(
      (item) => item.status !== 'ready' && !bumped.has(item.line_id),
    );
    for (const item of pending) {
      // Sequential: the bump endpoint is idempotent and remaps the order status.
      await bump(item.line_id);
    }
  };

  if (tickets.isPending) {
    return (
      <div className="kds-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (tickets.isError || !tickets.data) {
    return (
      <div className="kds-shell pt-6">
        <ErrorState message="Kitchen tickets unavailable." onRetry={() => void tickets.refetch()} />
      </div>
    );
  }

  return (
    <div className="kds-shell space-y-4 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="m-0 text-[0.7rem] uppercase tracking-[0.25em] text-muted">
            {session.staff.full_name} · {online ? 'live' : 'offline'}
          </p>
          <h1 className="rms-display m-0 text-3xl">Kitchen</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Station filter">
          {STATIONS.map((value) => (
            <button
              key={value}
              type="button"
              className="rms-chip"
              aria-pressed={station === value}
              onClick={() => setStation(value)}
            >
              {value}
            </button>
          ))}
        </div>
      </div>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      {tickets.data.tickets.length === 0 ? (
        <EmptyState title="No tickets on the line" hint="New orders land here in real time." />
      ) : (
        <div className="ticket-grid">
          {tickets.data.tickets.map((ticket) => (
            <TicketColumn
              key={ticket.order_id}
              ticket={ticket}
              station={station}
              bumped={bumped}
              reprintStatus={reprintStatus[ticket.order_id]}
              printJobId={trackedJobs[ticket.order_id]}
              onBump={(lineId) => void bump(lineId)}
              onBumpAll={() => void bumpAll(ticket)}
              onRecall={(lineId) => void recall(ticket, lineId)}
              onReprint={() => void reprintTicket(ticket)}
              onClickTicket={() => setMessage(`Ticket ${ticket.order_no}`)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function TicketColumn({
  ticket,
  station,
  bumped,
  reprintStatus,
  printJobId,
  onBump,
  onBumpAll,
  onRecall,
  onReprint,
  onClickTicket,
}: {
  ticket: KdsTicket;
  station: Station;
  bumped: Set<string>;
  reprintStatus: PrintJob['status'] | undefined;
  printJobId: string | undefined;
  onBump: (lineId: string) => void;
  onBumpAll: () => void;
  onRecall: (lineId: string) => void;
  onReprint: () => void;
  onClickTicket: () => void;
}): JSX.Element {
  const minutes = ticket.fired_at ? (Date.now() - new Date(ticket.fired_at).getTime()) / 60_000 : 0;
  const tone = minutes >= 15 ? 'late' : minutes >= 8 ? 'warn' : '';
  const groups = useMemo(() => {
    if (station !== 'expo') return [{ station, items: ticket.items }];
    const byStation = new Map<string, KdsTicket['items']>();
    for (const item of ticket.items) {
      const list = byStation.get(item.station) ?? [];
      list.push(item);
      byStation.set(item.station, list);
    }
    return [...byStation.entries()].map(([name, items]) => ({ station: name, items }));
  }, [station, ticket.items]);
  const pendingCount = ticket.items.filter(
    (item) => item.status !== 'ready' && !bumped.has(item.line_id),
  ).length;

  return (
    <Card
      className={`space-y-2 p-3 ${tone === 'late' ? '!border-danger' : ''}`}
      data-testid="kds-ticket"
    >
      <header className="flex items-start justify-between gap-2">
        <button type="button" className="text-left" onClick={onClickTicket}>
          <p className="rms-display m-0 text-xl leading-tight" data-testid="kds-order-no">
            {ticket.order_no}
          </p>
          <p className="m-0 text-xs uppercase tracking-wide text-muted">
            {ticket.table_label} · {ticket.channel}
          </p>
        </button>
        <TicketAge firedAt={ticket.fired_at} />
      </header>

      {ticket.allergy_flags.length > 0 ? <AllergyCallout flags={ticket.allergy_flags} /> : null}

      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          className="kds-action"
          disabled={pendingCount === 0}
          onClick={onBumpAll}
        >
          Bump all ({pendingCount})
        </button>
        <button type="button" className="kds-action" onClick={onReprint}>
          Reprint
        </button>
        {reprintStatus ? (
          <Badge tone={printJobStatusTone(reprintStatus)}>
            <span data-testid="print-status">print {reprintStatus}</span>
            {printJobId ? (
              <span className="text-[0.6rem] text-muted"> #{printJobId.slice(0, 6)}</span>
            ) : null}
          </Badge>
        ) : null}
      </div>

      <div className="space-y-2">
        {groups.map((group) => (
          <div key={group.station} className="space-y-1">
            {station === 'expo' ? (
              <p className="m-0 text-[0.65rem] font-bold uppercase tracking-[0.2em] text-muted">
                {group.station}
              </p>
            ) : null}
            <ul className="m-0 list-none space-y-1 p-0">
              {group.items.map((item) => {
                const done = item.status === 'ready' || bumped.has(item.line_id);
                return (
                  <li
                    key={item.line_id}
                    className="rms-ticket-line items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="m-0 truncate text-sm font-semibold">
                        {item.qty} × {item.name}
                      </p>
                      <p className="m-0 text-[0.7rem] uppercase tracking-wide text-muted">
                        {item.station}
                      </p>
                      {item.notes ? <p className="m-0 text-xs text-warn">“{item.notes}”</p> : null}
                      {item.allergy_callout ? (
                        <p className="m-0 text-[0.7rem] font-bold text-danger">
                          {item.allergy_callout}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 gap-1">
                      {done ? (
                        <>
                          <button type="button" className="bump-btn" disabled aria-label="Done">
                            ✓
                          </button>
                          <button
                            type="button"
                            className="recall-btn"
                            onClick={() => onRecall(item.line_id)}
                            aria-label={`Recall ${item.name}`}
                          >
                            Recall
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="bump-btn"
                          onClick={() => onBump(item.line_id)}
                          aria-label={`Bump ${item.name}`}
                        >
                          Bump
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {bumped.size > 0 ? <Badge tone="warn">{bumped.size} pending sync</Badge> : null}
    </Card>
  );
}
