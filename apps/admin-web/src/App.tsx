import { RouterProvider } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { loadAdmin, refresh, type AdminSession } from './auth.js';
import { router } from './router.js';
import { LoginScreen } from './screens/Login.js';
import { AdminProvider } from './state.js';

export function App(): JSX.Element {
  const [session, setSession] = useState<AdminSession | null>(() => loadAdmin());

  useEffect(() => {
    if (!session) return;
    const age = Date.now() - (session.obtained_at ?? 0);
    if (age > 13 * 60_000) {
      void refresh().then((next) => setSession(next));
    }
  }, [session]);

  if (!session) {
    return <LoginScreen onSession={(next) => setSession(next)} />;
  }

  return (
    <AdminProvider
      session={session}
      onSession={(next) => setSession(next)}
      onLogout={() => setSession(null)}
    >
      <RouterProvider router={router} />
    </AdminProvider>
  );
}
