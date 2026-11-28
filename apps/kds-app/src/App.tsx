import {
  Badge,
  BranchSelect,
  Button,
  ConnectivityBanner,
  connectRealtime,
  useActiveBranch,
  useOnline,
  useOutboxCount,
} from '@rms/ui-kit';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { outbox } from './api.js';
import { clearSession, loadSession, refresh, type StaffSession } from './auth.js';
import { BoardScreen } from './screens/Board.js';
import { LoginScreen } from './screens/Login.js';

export function App(): JSX.Element {
  const [session, setSession] = useState<StaffSession | null>(() => loadSession());
  const [alert, setAlert] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [branchId, setBranchId] = useActiveBranch(session?.staff.branch_ids ?? []);
  const online = useOnline();
  const pending = useOutboxCount(outbox);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!session) return;
    const age = Date.now() - (session.obtained_at ?? 0);
    if (age > 13 * 60_000) {
      void refresh().then((next) => setSession(next));
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    const connection = connectRealtime({
      namespace: '/kds',
      token: session.access_token,
      cursorKey: 'rms.kds.lastEventId',
      onEvent: (envelope) => {
        if (
          envelope.type === 'order.fired' ||
          envelope.type === 'order.item_added' ||
          envelope.type === 'order.placed'
        ) {
          const payload = envelope.payload as { order_no?: string };
          setAlert(
            payload.order_no ? `New ticket ${payload.order_no}` : 'A new kitchen ticket arrived',
          );
          if (soundOn) beep();
        }
        void queryClient.invalidateQueries({ queryKey: ['tickets'] });
      },
      onResync: () => {
        void queryClient.invalidateQueries();
      },
    });
    return () => connection.disconnect();
  }, [queryClient, session, soundOn]);

  if (!session) {
    return <LoginScreen onSession={(next) => setSession(next)} />;
  }

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line">
        <div className="kds-shell flex items-center justify-between gap-2 py-2">
          <div className="flex items-center gap-2">
            <BranchSelect
              branchIds={session.staff.branch_ids}
              value={branchId}
              onChange={setBranchId}
            />
            <Badge tone={online ? 'ok' : 'danger'}>{online ? 'connected' : 'offline'}</Badge>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => setSoundOn((value) => !value)}>
              {soundOn ? 'Sound on' : 'Muted'}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                clearSession();
                setSession(null);
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
        <div className="kds-shell pb-2">
          <ConnectivityBanner online={online} pending={pending} />
        </div>
      </header>
      <main>
        <BoardScreen session={session} />
      </main>

      {alert ? (
        <div className="fixed bottom-3 left-1/2 z-30 w-[min(92vw,30rem)] -translate-x-1/2">
          <div className="rms-banner rms-banner--offline items-center justify-between">
            <span className="font-semibold">{alert}</span>
            <button type="button" className="underline" onClick={() => setAlert(null)}>
              dismiss
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** UI-24: short two-tone alert for a new ticket. Best-effort - browsers may block it. */
function beep(): void {
  try {
    const context = new AudioContext();
    const gain = context.createGain();
    gain.gain.value = 0.06;
    gain.connect(context.destination);
    for (const [frequency, offset] of [
      [880, 0],
      [1_176, 0.18],
    ] as const) {
      const oscillator = context.createOscillator();
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start(context.currentTime + offset);
      oscillator.stop(context.currentTime + offset + 0.14);
    }
    window.setTimeout(() => void context.close(), 500);
  } catch {
    // audio is optional; the banner still shows
  }
}
