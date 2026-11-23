import { createApiClient, Outbox } from '@rms/ui-kit';
import { clearSession, loadSession } from './session.js';

export const api = createApiClient({
  token: () => loadSession()?.session_token ?? null,
  onUnauthorized: () => clearSession(),
});

/** Guest mutations survive a dead WAN; they replay with their idempotency key. */
export const outbox = new Outbox('rms-guest-outbox', api);
