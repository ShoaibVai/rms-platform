import { Button, Card, Field, problemText } from '@rms/ui-kit';
import { useState } from 'react';
import { login, type StaffSession } from '../auth.js';

export function LoginScreen({
  onSession,
}: {
  onSession: (session: StaffSession) => void;
}): JSX.Element {
  const [email, setEmail] = useState('waiter@demo.rms');
  const [password, setPassword] = useState('demo1234!');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <Card className="w-full max-w-sm space-y-5 p-6">
        <header className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.3em] text-accent">RMS Staff</p>
          <h1 className="rms-display m-0 text-3xl">Start of shift</h1>
          <p className="m-0 text-sm text-muted">Sign in with your restaurant account.</p>
        </header>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setError(null);
            login(email, password)
              .then(onSession)
              .catch((caught: unknown) => setError(problemText(caught)))
              .finally(() => setBusy(false));
          }}
        >
          <Field label="Email">
            <input
              className="rms-input"
              type="email"
              name="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Field label="Password">
            <input
              className="rms-input"
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          {error ? (
            <p className="m-0 text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" size="lg" className="w-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
        <p className="m-0 text-xs text-muted">Demo: waiter@demo.rms · demo1234!</p>
      </Card>
    </div>
  );
}
