import type { KdsTicket, KdsTicketsResponse } from '@rms/shared-types';
import {
  AllergyCallout,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Skeleton,
  TicketAge,
  problemText,
  useOnline,
  useOutboxFlush,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, outbox } from '../api.js';
import type { StaffSession } from '../auth.js';

const STATIONS = ['expo', 'grill', 'fry', 'cold'] as const;
type Station = (typeof STATIONS)[number];

export function BoardScreen({ session }: { session: StaffSession }): JSX.Element {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [station, setStation] = useState<Station>('expo');
  const [bumped, setBumped] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);

  const tickets = useQuery({
    queryKey: ['tickets', station],
    queryFn: () =>
      api.get<KdsTicketsResponse>(
        station === 'expo' ? '/s/kds/tickets' : `/s/kds/tickets?station=${station}`,
      ),
    refetchInterval: online ? 20_000 : false,
  });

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
        setMessage('Offline — bump queued and will replay.');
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
              bumped={bumped}
              onBump={(lineId) => void bump(lineId)}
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
  bumped,
  onBump,
  onClickTicket,
}: {
  ticket: KdsTicket;
  bumped: Set<string>;
  onBump: (lineId: string) => void;
  onClickTicket: () => void;
}): JSX.Element {
  const minutes = ticket.fired_at ? (Date.now() - new Date(ticket.fired_at).getTime()) / 60_000 : 0;
  const tone = minutes >= 15 ? 'late' : minutes >= 8 ? 'warn' : '';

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

      <ul className="m-0 list-none space-y-1 p-0">
        {ticket.items.map((item) => {
          const done = item.status === 'ready' || bumped.has(item.line_id);
          return (
            <li key={item.line_id} className="rms-ticket-line items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="m-0 truncate text-sm font-semibold">
                  {item.qty} × {item.name}
                </p>
                <p className="m-0 text-[0.7rem] uppercase tracking-wide text-muted">
                  {item.station}
                </p>
                {item.notes ? <p className="m-0 text-xs text-warn">“{item.notes}”</p> : null}
                {item.allergy_callout ? (
                  <p className="m-0 text-[0.7rem] font-bold text-danger">{item.allergy_callout}</p>
                ) : null}
              </div>
              <button
                type="button"
                className="bump-btn"
                disabled={done}
                onClick={() => onBump(item.line_id)}
                aria-label={`Bump ${item.name}`}
              >
                {done ? '✓' : 'Bump'}
              </button>
            </li>
          );
        })}
      </ul>

      {bumped.size > 0 ? <Badge tone="warn">{bumped.size} pending sync</Badge> : null}
    </Card>
  );
}
