import type { PermissionKey, RoleKey } from '@rms/shared-types';

const KEY = 'rms.admin.session';

export interface AdminSession {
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

export function loadAdmin(): AdminSession | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as AdminSession) : null;
  } catch {
    return null;
  }
}

export function saveAdmin(session: AdminSession): AdminSession {
  const stored = { ...session, obtained_at: Date.now() };
  window.localStorage.setItem(KEY, JSON.stringify(stored));
  return stored;
}

export function clearAdmin(): void {
  window.localStorage.removeItem(KEY);
}

export async function login(email: string, password: string): Promise<AdminSession> {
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
  return saveAdmin((await response.json()) as AdminSession);
}

export async function refresh(): Promise<AdminSession | null> {
  const current = loadAdmin();
  if (!current) return null;
  const response = await fetch('/s/auth/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: current.refresh_token }),
  });
  if (!response.ok) {
    clearAdmin();
    return null;
  }
  return saveAdmin((await response.json()) as AdminSession);
}

/**
 * UI-35: branch switching is a re-scoped token, not a re-login. The response
 * carries only a new access token, so the refresh chain stays intact.
 */
export async function switchBranch(branchId: string): Promise<AdminSession | null> {
  const current = loadAdmin();
  if (!current) return null;
  const response = await fetch(`/a/branches/${branchId}/switch`, {
    headers: { authorization: `Bearer ${current.access_token}` },
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { session_token: string };
  return saveAdmin({ ...current, access_token: body.session_token });
}
