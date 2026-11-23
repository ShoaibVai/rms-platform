import { createApiClient } from '@rms/ui-kit';
import { clearAdmin, loadAdmin } from './auth.js';

export const api = createApiClient({
  token: () => loadAdmin()?.access_token ?? null,
  onUnauthorized: () => clearAdmin(),
});
