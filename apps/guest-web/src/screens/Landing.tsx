import { Button, Card, Field } from '@rms/ui-kit';
import { useState } from 'react';
import { mintSession, type GuestSession } from '../session.js';

export function LandingScreen({
  error,
  onSession,
  busy,
}: {
  error: string | null;
  busy: boolean;
  onSession: (session: GuestSession) => void;
}): JSX.Element {
  const [code, setCode] = useState('');

  return (
    <div className="guest-shell flex min-h-dvh flex-col justify-center gap-6">
      <header className="space-y-2">
        <p className="m-0 text-xs uppercase tracking-[0.3em] text-accent">RMS</p>
        <h1 className="rms-display m-0 text-4xl leading-tight">Welcome to the table.</h1>
        <p className="m-0 text-muted">
          Scan the QR on your table, or paste the table code to see the menu and order.
        </p>
      </header>

      <Card className="p-5">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!code.trim()) return;
            void mintSession(code.trim()).then(onSession);
          }}
        >
          <Field label="Table code">
            <input
              className="rms-input"
              name="table"
              autoComplete="off"
              placeholder="qr-branch-1-t08"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <Button type="submit" size="lg" className="w-full" disabled={busy || code.trim() === ''}>
            {busy ? 'Opening…' : 'Open menu'}
          </Button>
        </form>
      </Card>

      {error ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
