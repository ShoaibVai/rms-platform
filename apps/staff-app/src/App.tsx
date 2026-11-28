import {
  Badge,
  BranchSelect,
  Button,
  ConnectivityBanner,
  connectRealtime,
  useActiveBranch,
  useHashRoute,
  useOnline,
  useOutboxCount,
  useOutboxFlush,
  type FlushResult,
} from '@rms/ui-kit';
import type { StaffCreateOrderResponse } from '@rms/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { outbox } from './api.js';
import { clearStaff, loadStaff, refreshStaff, type StaffSession } from './auth.js';
import { ApprovalsScreen } from './screens/Approvals.js';
import { FloorScreen } from './screens/Floor.js';
import { LoginScreen } from './screens/Login.js';
import { OrderScreen } from './screens/Order.js';
import { PaymentsScreen } from './screens/Payments.js';
import { ShiftScreen } from './screens/Shift.js';

export function App(): JSX.Element {
  const [session, setSession] = useState<StaffSession | null>(() => loadStaff());
  const [alert, setAlert] = useState<string | null>(null);
  const { path, navigate } = useHashRoute('/floor');
  const [branchId, setBranchId] = useActiveBranch(session?.staff.branch_ids ?? []);
  const online = useOnline();
  const pending = useOutboxCount(outbox);
  const queryClient = useQueryClient();

  // OPS-01/05: a queued offline order is created first; fire it as soon as the
  // server returns the order id so the kitchen never misses it (ADR-006).
  useOutboxFlush(
    outbox,
    useCallback((result: FlushResult) => {
      for (const accepted of result.accepted) {
        if (accepted.write.path !== '/s/orders') continue;
        const created = accepted.response as StaffCreateOrderResponse | null;
        const orderId = created?.order?.id;
        if (orderId) {
          void outbox.enqueue({
            method: 'POST',
            path: `/s/orders/${orderId}/fire`,
            label: 'Fire queued order',
          });
        }
      }
    }, []),
  );

  // Refresh the 15-minute access token if the app sat idle.
  useEffect(() => {
    if (!session) return;
    const age = Date.now() - (session.obtained_at ?? 0);
    if (age > 13 * 60_000) {
      void refreshStaff().then((next) => {
        if (next) setSession(next);
        else setSession(null);
      });
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    const connection = connectRealtime({
      namespace: '/staff',
      token: session.access_token,
      cursorKey: 'rms.staff.lastEventId',
      onEvent: (envelope) => {
        if (envelope.type === 'human_help.requested') {
          const payload = envelope.payload as { table_label?: string };
          setAlert(
            payload.table_label ? `Table ${payload.table_label} needs help` : 'A table needs help',
          );
        }
        void queryClient.invalidateQueries({ queryKey: ['floor'] });
        void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      },
      onResync: () => {
        void queryClient.invalidateQueries();
      },
    });
    return () => connection.disconnect();
  }, [queryClient, session]);

  if (!session) {
    return <LoginScreen onSession={(next) => setSession(next)} />;
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b border-line bg-[color-mix(in_srgb,var(--rms-bg)_90%,transparent)] backdrop-blur">
        <div className="staff-shell flex flex-wrap items-center justify-between gap-2 py-3">
          <div>
            <p className="m-0 text-[0.7rem] uppercase tracking-[0.25em] text-muted">RMS Staff</p>
            <p className="rms-display m-0 text-lg leading-tight">{session.staff.full_name}</p>
          </div>
          <nav className="flex items-center gap-1" aria-label="Sections">
            {[
              { id: '/order', label: 'Order' },
              { id: '/floor', label: 'Floor' },
              { id: '/payments', label: 'Payments' },
              { id: '/approvals', label: 'Approvals' },
              { id: '/shift', label: 'Shift' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`rms-chip ${path === tab.id ? '!border-accent !text-accent' : ''}`}
                aria-current={path === tab.id ? 'page' : undefined}
                onClick={() => navigate(tab.id)}
              >
                {tab.label}
              </button>
            ))}
            <BranchSelect
              branchIds={session.staff.branch_ids}
              value={branchId}
              onChange={setBranchId}
            />
            <Badge tone={online ? 'ok' : 'danger'}>{online ? 'live' : 'offline'}</Badge>
            <Button
              variant="ghost"
              onClick={() => {
                clearStaff();
                setSession(null);
              }}
            >
              Sign out
            </Button>
          </nav>
        </div>
        <div className="staff-shell pb-2">
          <ConnectivityBanner online={online} pending={pending} />
        </div>
      </header>

      <main>
        {path === '/order' ? (
          <OrderScreen session={session} />
        ) : path === '/payments' ? (
          <PaymentsScreen />
        ) : path === '/approvals' ? (
          <ApprovalsScreen />
        ) : path === '/shift' ? (
          <ShiftScreen session={session} />
        ) : (
          <FloorScreen session={session} />
        )}
      </main>

      {alert ? (
        <div className="fixed bottom-4 left-1/2 z-20 w-[min(92vw,28rem)] -translate-x-1/2">
          <div className="rms-banner rms-banner--offline justify-between">
            <span>{alert}</span>
            <button type="button" className="underline" onClick={() => setAlert(null)}>
              dismiss
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
