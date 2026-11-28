import type { PermissionKey, RoleKey } from '@rms/shared-types';
import { resolveActiveBranch } from '@rms/ui-kit';

const KEY = 'rms.staff.session';

export interface StaffSession {
  staff: {
    id: string;
    full_name: string;
    org_id: string;
    branch_ids: string[];
    role_keys: RoleKey[];
  };
  access_token: string;
  refresh_token: string;
  expires_in: number;
  permissions: PermissionKey[];
  obtained_at?: number;
}

export function loadStaff(): StaffSession | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as StaffSession) : null;
  } catch {
    return null;
  }
}

export function saveStaff(session: StaffSession): StaffSession {
  const stored = { ...session, obtained_at: Date.now() };
  window.localStorage.setItem(KEY, JSON.stringify(stored));
  return stored;
}

export function clearStaff(): void {
  window.localStorage.removeItem(KEY);
}

export async function login(email: string, password: string): Promise<StaffSession> {
  const response = await fetch('/s/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as {
      detail?: string;
      title?: string;
    } | null;
    throw new Error(problem?.detail ?? problem?.title ?? 'Sign-in failed');
  }
  return saveStaff((await response.json()) as StaffSession);
}

/** Silent refresh — tokens live 15 minutes (TEC-09). */
export async function refreshStaff(): Promise<StaffSession | null> {
  const current = loadStaff();
  if (!current) return null;
  const response = await fetch('/s/auth/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: current.refresh_token }),
  });
  if (!response.ok) {
    clearStaff();
    return null;
  }
  return saveStaff((await response.json()) as StaffSession);
}

export function branchIdOf(session: StaffSession): string | undefined {
  return resolveActiveBranch(session.staff.branch_ids) || undefined;
}
