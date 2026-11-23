import { createApiClient, Outbox } from '@rms/ui-kit';
import { clearSession, loadSession } from './auth.js';

export const api = createApiClient({
  token: () => loadSession()?.access_token ?? null,
  onUnauthorized: () => clearSession(),
});

/** KDS bumps queue locally when the WAN drops and replay idempotently (ADR-006). */
export const outbox = new Outbox('rms-kds-outbox', api);
