import { Badge, Button, Card, Field } from '@rms/ui-kit';
import { useState } from 'react';
import { mintSession, type GuestSession } from '../session.js';

const STEPS = [
  { title: 'Scan', hint: 'Point your camera at the QR on the table.' },
  { title: 'Order', hint: 'Browse the menu or just talk to the voice waiter.' },
  { title: 'Relax', hint: 'Watch the live status and settle the bill here.' },
] as const;

/**
 * SCR-01 / UI-01: the QR landing. A cold scan lands here with `?table=…`, which
 * `App` mints automatically; everyone else can type the table code.
 */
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
  const [submitError, setSubmitError] = useState<string | null>(null);
  const trimmed = code.trim();
  const shownError = submitError ?? error;

  function openTable(): void {
    if (!trimmed) return;
    setSubmitError(null);
    void mintSession(trimmed)
      .then(onSession)
      .catch((failure: unknown) =>
        setSubmitError(
          failure instanceof Error ? failure.message : 'This table code is not valid.',
        ),
      );
  }

  return (
    <div className="guest-landing">
      <div className="guest-shell guest-landing__inner">
        <section className="guest-hero" aria-labelledby="guest-hero-title">
          <p className="guest-hero__eyebrow">RMS · table service</p>
          <h1 id="guest-hero-title" className="rms-display guest-hero__title">
            Your table, <span className="guest-hero__accent">your pace.</span>
          </h1>
          <p className="guest-hero__lede">
            The full menu, a voice waiter and the bill — all in this browser. No app to install, no
            queue at the counter.
          </p>
          <div className="guest-hero__badges">
            <Badge tone="ok">Live order status</Badge>
            <Badge>Voice ordering</Badge>
            <Badge>Pay at the table</Badge>
          </div>
        </section>

        <Card className="p-5">
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              openTable();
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
            <Button type="submit" size="lg" className="w-full" disabled={busy || trimmed === ''}>
              {busy ? 'Opening…' : 'Open menu'}
            </Button>
          </form>
          <p className="m-0 mt-3 text-xs text-muted">
            Scanning the QR on your table opens this page with the code already filled in.
          </p>
        </Card>

        <ol className="guest-steps" aria-label="How it works">
          {STEPS.map((step, index) => (
            <li key={step.title}>
              <span className="guest-steps__index">{String(index + 1).padStart(2, '0')}</span>
              <strong>{step.title}</strong>
              <span className="guest-steps__hint">{step.hint}</span>
            </li>
          ))}
        </ol>

        {shownError ? (
          <p className="m-0 text-sm text-danger" role="alert">
            {shownError}
          </p>
        ) : null}
      </div>
    </div>
  );
}
