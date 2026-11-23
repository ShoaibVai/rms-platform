import { createApiClient, Outbox } from '@rms/ui-kit';
import { clearStaff, loadStaff } from './auth.js';

export const api = createApiClient({
  token: () => loadStaff()?.access_token ?? null,
  onUnauthorized: () => clearStaff(),
});

export const outbox = new Outbox('rms-staff-outbox', api);
