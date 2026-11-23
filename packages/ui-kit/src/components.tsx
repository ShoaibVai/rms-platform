import type { ButtonHTMLAttributes, HTMLAttributes, PropsWithChildren, ReactNode } from 'react';
import { useNow } from './hooks.js';

export function Card({
  children,
  className = '',
  ...rest
}: PropsWithChildren<{ className?: string } & HTMLAttributes<HTMLDivElement>>): JSX.Element {
  return (
    <div className={`rms-card ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'md' | 'lg';
}): JSX.Element {
  const variants = { primary: '', ghost: 'rms-btn--ghost', danger: 'rms-btn--danger' };
  return (
    <button
      type="button"
      className={`rms-btn ${variants[variant]} ${size === 'lg' ? 'rms-btn--lg' : ''} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: PropsWithChildren<{ tone?: 'neutral' | 'ok' | 'warn' | 'danger' }>): JSX.Element {
  return (
    <span className={`rms-badge ${tone === 'neutral' ? '' : `rms-badge--${tone}`}`}>
      {children}
    </span>
  );
}

export function Spinner({ label }: { label?: string }): JSX.Element {
  return (
    <div className="flex items-center gap-3 text-sm rms-muted" role="status">
      <span className="rms-spinner" aria-hidden="true" />
      {label ?? 'Loading…'}
    </div>
  );
}

export function Skeleton({ lines = 3 }: { lines?: number }): JSX.Element {
  return (
    <div className="space-y-3" aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <div
          key={index}
          className="rms-skeleton"
          style={{ height: index === 0 ? '2.2rem' : '1rem', width: `${90 - index * 12}%` }}
        />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div className="rms-empty">
      <p className="rms-display m-0 text-xl">{title}</p>
      {hint ? <p className="mt-2 text-sm">{hint}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}): JSX.Element {
  return (
    <div className="rms-card p-5" role="alert">
      <p className="m-0 font-semibold">{message}</p>
      {onRetry ? (
        <Button variant="ghost" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function ConnectivityBanner({
  online,
  pending,
}: {
  online: boolean;
  pending: number;
}): JSX.Element | null {
  if (online && pending === 0) return null;
  return (
    <div className={`rms-banner ${online ? '' : 'rms-banner--offline'}`} role="status">
      <span aria-hidden="true">{online ? '↻' : '⚠'}</span>
      <span>
        {online
          ? `Syncing ${pending} change${pending === 1 ? '' : 's'}…`
          : `Offline — ${pending} change${pending === 1 ? '' : 's'} queued`}
      </span>
    </div>
  );
}

export function AllergyCallout({ flags }: { flags: string[] }): JSX.Element | null {
  if (flags.length === 0) return null;
  return (
    <p className="rms-allergy m-0">
      <span aria-hidden="true">⚠</span> ALLERGY: {flags.join(', ').toUpperCase()}
    </p>
  );
}

/**
 * KDS ticket aging (UI-19): green < 8 min, amber < 15, red after. Computed from
 * `fired_at`; no polling loop — one shared clock per screen.
 */
export function TicketAge({ firedAt }: { firedAt: string | null }): JSX.Element {
  const now = useNow();
  if (!firedAt) return <Badge tone="warn">queued</Badge>;
  const minutes = Math.max(0, Math.floor((now - new Date(firedAt).getTime()) / 60_000));
  const tone = minutes >= 15 ? 'danger' : minutes >= 8 ? 'warn' : 'ok';
  return <Badge tone={tone}>{minutes}m</Badge>;
}

export function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
}): JSX.Element {
  return (
    <div className="rms-card p-4">
      <p className="m-0 text-xs uppercase tracking-wide rms-muted">{label}</p>
      <p className="rms-display m-0 mt-1 text-2xl">{value}</p>
      {hint ? <p className="m-0 mt-1 text-xs rms-muted">{hint}</p> : null}
    </div>
  );
}

export function Field({ label, children }: PropsWithChildren<{ label: string }>): JSX.Element {
  return (
    <label className="block">
      <span className="rms-label">{label}</span>
      {children}
    </label>
  );
}
