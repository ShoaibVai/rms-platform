import type { GuestSessionResponse } from '@rms/shared-types';

const KEY = 'rms.guest.session';

export type GuestSession = GuestSessionResponse;

export function loadSession(): GuestSession | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as GuestSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: GuestSession): void {
  window.localStorage.setItem(KEY, JSON.stringify(session));
}

export function clearSession(): void {
  window.localStorage.removeItem(KEY);
}

/** QR landing: the printed code links to `?table=<qr_token>` (SCR-01). */
export async function mintSession(qrToken: string): Promise<GuestSession> {
  const response = await fetch('/g/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ qr_token: qrToken }),
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(body?.detail ?? 'This table code is not valid.');
  }

  const session = (await response.json()) as GuestSession;
  saveSession(session);
  return session;
}
