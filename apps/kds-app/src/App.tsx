import {
  Badge,
  Button,
  ConnectivityBanner,
  connectRealtime,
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
      onEvent: () => {
        void queryClient.invalidateQueries({ queryKey: ['tickets'] });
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
      <header className="border-b border-line">
        <div className="kds-shell flex items-center justify-between gap-2 py-2">
          <Badge tone={online ? 'ok' : 'danger'}>{online ? 'connected' : 'offline'}</Badge>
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
        <div className="kds-shell pb-2">
          <ConnectivityBanner online={online} pending={pending} />
        </div>
      </header>
      <main>
        <BoardScreen session={session} />
      </main>
    </div>
  );
}
