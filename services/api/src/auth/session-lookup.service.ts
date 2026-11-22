import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { PERMISSION_KEYS, ROLES } from '@rms/shared-types';
import { PRISMA } from '../config/tokens.js';
import type { AuthLookup, GuestSessionLookup } from './auth.types.js';

const guestLookupSchema = z.object({
  org_id: z.string().uuid(),
  branch_id: z.string().uuid(),
  branch_code: z.string(),
  branch_name: z.string(),
  locale: z.string(),
  currency: z.string(),
  timezone: z.string(),
  menu_version: z.coerce.number().int().positive(),
  table_id: z.string().uuid(),
  table_label: z.string(),
  table_status: z.string(),
});

const authLookupSchema = z.object({
  staff_id: z.string().uuid(),
  org_id: z.string().uuid(),
  password_hash: z.string().nullable(),
  is_active: z.boolean(),
  full_name: z.string(),
  branch_ids: z.array(z.string().uuid()),
  role_keys: z.array(z.enum(ROLES)),
  permissions: z.array(z.enum(PERMISSION_KEYS)),
});

/**
 * Reads the SECURITY DEFINER lookups used before a tenant session exists.
 *
 * Login and QR bootstrap cannot read tenant tables directly: RLS correctly hides
 * them until `rms.org_id` / `rms.branch_ids` are set (ADR-004). These functions are
 * the only unauthenticated read paths and return the minimum required fields.
 */
@Injectable()
export class SessionLookupService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async guestByQrToken(qrToken: string): Promise<GuestSessionLookup | null> {
    const rows = await this.prisma.$queryRaw<Array<{ lookup: unknown }>>`
      SELECT rms_guest_session_lookup(${qrToken}) AS lookup
    `;
    const raw = rows[0]?.lookup;
    if (raw === null || raw === undefined) return null;
    return guestLookupSchema.parse(raw);
  }

  async staffByEmail(email: string): Promise<AuthLookup | null> {
    const rows = await this.prisma.$queryRaw<Array<{ lookup: unknown }>>`
      SELECT rms_auth_lookup(${email}::citext) AS lookup
    `;
    const raw = rows[0]?.lookup;
    if (raw === null || raw === undefined) return null;
    return authLookupSchema.parse(raw);
  }
}
