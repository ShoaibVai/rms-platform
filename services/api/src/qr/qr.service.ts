import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { guestSessions } from '@rms/db/drizzle';
import { localeSchema } from '@rms/shared-types';
import type { GuestSessionResponse } from '@rms/shared-types';
import { notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { SessionLookupService } from '../auth/session-lookup.service.js';
import { TokenService } from '../auth/token.service.js';

/**
 * QR bootstrap (CUS-01): a printed per-table code mints a table-scoped guest session.
 * The lookup runs through a SECURITY DEFINER function because no tenant context
 * exists yet; the session row is then created under a branch-scoped transaction.
 */
@Injectable()
export class QrService {
  constructor(
    private readonly lookup: SessionLookupService,
    private readonly tokens: TokenService,
    private readonly tenant: TenantService,
  ) {}

  async mintSession(qrToken: string): Promise<GuestSessionResponse> {
    const found = await this.lookup.guestByQrToken(qrToken);
    if (!found || found.table_status === 'blocked') {
      throw notFound('This QR code is not active');
    }

    const sessionId = randomUUID();
    const tenant = { orgId: found.org_id, branchIds: [found.branch_id] };

    // The stored value is a hash of the *signed* token the client presents, so a
    // rotated/forged token cannot bind to this session row (TEC-09).
    const sessionToken = this.tokens.signGuestToken({
      sessionId,
      orgId: found.org_id,
      branchId: found.branch_id,
      tableId: found.table_id,
    });

    await this.tenant.drizzleTransactionFor(tenant, async (tx) => {
      await tx.insert(guestSessions).values({
        id: sessionId,
        branchId: found.branch_id,
        tableId: found.table_id,
        token: this.tokens.hashToken(sessionToken),
        locale: found.locale,
      });
    });

    const locale = localeSchema.safeParse(found.locale).success
      ? (found.locale as GuestSessionResponse['locale'])
      : 'en';
    const currency = found.currency as GuestSessionResponse['branch']['currency'];

    return {
      session_token: sessionToken,
      branch: {
        id: found.branch_id,
        code: found.branch_code,
        name: found.branch_name,
        locale,
        currency,
        timezone: found.timezone,
      },
      table: { id: found.table_id, label: found.table_label },
      locale,
    };
  }
}
