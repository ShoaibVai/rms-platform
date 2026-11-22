import type { PermissionKey, RoleKey } from '@rms/shared-types';

/** RS256 access token claims (TEC-09). */
export interface StaffTokenPayload {
  sub: string;
  org_id: string;
  branch_ids: string[];
  role_keys: RoleKey[];
  typ: 'staff';
}

/** Signed refresh token: stateless verification, stateful rotation/revocation. */
export interface RefreshTokenPayload {
  sub: string;
  org_id: string;
  typ: 'refresh';
  jti: string;
}

/** Opaque HMAC guest token payload (table-scoped, no PII). */
export interface GuestTokenPayload {
  typ: 'guest';
  /** guest_sessions.id */
  sid: string;
  /** org id */
  oid: string;
  /** branch id */
  bid: string;
  /** table id */
  tid: string | null;
  /** unix seconds */
  exp: number;
}

export interface GuestSessionLookup {
  org_id: string;
  branch_id: string;
  branch_code: string;
  branch_name: string;
  locale: string;
  currency: string;
  timezone: string;
  menu_version: number;
  table_id: string;
  table_label: string;
  table_status: string;
}

export interface AuthLookup {
  staff_id: string;
  org_id: string;
  password_hash: string | null;
  is_active: boolean;
  full_name: string;
  branch_ids: string[];
  role_keys: RoleKey[];
  permissions: PermissionKey[];
}
