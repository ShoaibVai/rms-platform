import { Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import {
  and,
  eq,
  isNull,
  refreshTokens,
  roles as rolesTable,
  staffBranchRoles,
  staffUsers,
} from '@rms/db/drizzle';
import type { PermissionKey, RoleKey } from '@rms/shared-types';
import { unauthorized } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { RolesService } from './roles.service.js';
import { SessionLookupService } from './session-lookup.service.js';
import { TokenService } from './token.service.js';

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
}

/**
 * Staff/admin authentication (TEC-09).
 *
 * Passwords are argon2id; access tokens are 15-minute RS256 JWTs; refresh tokens
 * rotate on every use and a revoked token presented again revokes the whole family
 * (reuse detection).
 */
@Injectable()
export class AuthService {
  /** Verified against when the email is unknown, so timing does not leak existence. */
  private decoyHashPromise: Promise<string> | null = null;

  constructor(
    private readonly lookup: SessionLookupService,
    private readonly tokens: TokenService,
    private readonly roles: RolesService,
    private readonly tenant: TenantService,
  ) {}

  async login(email: string, password: string): Promise<StaffSession> {
    const account = await this.lookup.staffByEmail(email);
    const hash = account?.password_hash ?? (await this.decoyHash());
    const passwordOk = await argon2.verify(hash, password).catch(() => false);

    if (!account || !passwordOk || !account.is_active || account.branch_ids.length === 0) {
      throw unauthorized('Invalid email or password');
    }

    const refresh = await this.tokens.signRefreshToken(account.staff_id, account.org_id);
    await this.tenant.drizzleTransactionFor(
      { orgId: account.org_id, branchIds: account.branch_ids },
      async (tx) => {
        await tx.insert(refreshTokens).values({
          staffId: account.staff_id,
          tokenHash: refresh.tokenHash,
          expiresAt: refresh.expiresAt,
        });
      },
    );

    return this.issueSession({
      staffId: account.staff_id,
      orgId: account.org_id,
      branchIds: account.branch_ids,
      roleKeys: account.role_keys,
      fullName: account.full_name,
      refreshToken: refresh.refreshToken,
    });
  }

  async refresh(refreshToken: string): Promise<StaffSession> {
    const claims = await this.tokens.verifyRefreshToken(refreshToken);
    const tokenHash = this.tokens.hashToken(refreshToken);
    const tenant = { orgId: claims.org_id, branchIds: [] };

    const state = await this.tenant.drizzleTransactionFor(tenant, async (tx) => {
      const [row] = await tx
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, tokenHash))
        .limit(1);
      if (!row || row.staffId !== claims.sub) return null;

      const [staff] = await tx
        .select({
          id: staffUsers.id,
          orgId: staffUsers.orgId,
          fullName: staffUsers.fullName,
          isActive: staffUsers.isActive,
        })
        .from(staffUsers)
        .where(eq(staffUsers.id, claims.sub))
        .limit(1);
      if (!staff) return null;

      const assignments = await tx
        .select({ branchId: staffBranchRoles.branchId, roleKey: rolesTable.key })
        .from(staffBranchRoles)
        .innerJoin(rolesTable, eq(rolesTable.id, staffBranchRoles.roleId))
        .where(eq(staffBranchRoles.staffId, claims.sub));

      return { row, staff, assignments };
    });

    if (!state || !state.staff.isActive) {
      throw unauthorized('Invalid refresh token');
    }

    if (state.row.revokedAt) {
      // Reuse of a rotated token: revoke the whole family, then fail.
      await this.tenant.drizzleTransactionFor(tenant, async (tx) => {
        await tx
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.staffId, claims.sub), isNull(refreshTokens.revokedAt)));
      });
      throw unauthorized('Refresh token reuse detected; all sessions revoked');
    }

    if (state.row.expiresAt.getTime() <= Date.now()) {
      throw unauthorized('Refresh token expired');
    }

    const branchIds = [...new Set(state.assignments.map((row) => row.branchId))];
    const roleKeys = [...new Set(state.assignments.map((row) => row.roleKey as RoleKey))];
    const next = await this.tokens.signRefreshToken(claims.sub, claims.org_id);

    const rotated = await this.tenant.drizzleTransactionFor(
      { orgId: claims.org_id, branchIds },
      async (tx) => {
        const revoked = await tx
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(refreshTokens.revokedAt)))
          .returning({ id: refreshTokens.id });
        if (revoked.length !== 1) return false;
        await tx.insert(refreshTokens).values({
          staffId: claims.sub,
          tokenHash: next.tokenHash,
          expiresAt: next.expiresAt,
        });
        return true;
      },
    );

    if (!rotated) throw unauthorized('Refresh token already used');

    return this.issueSession({
      staffId: state.staff.id,
      orgId: claims.org_id,
      branchIds,
      roleKeys,
      fullName: state.staff.fullName,
      refreshToken: next.refreshToken,
    });
  }

  async logout(refreshToken: string): Promise<void> {
    const claims = await this.tokens.verifyRefreshToken(refreshToken).catch(() => null);
    if (!claims) return;

    const tokenHash = this.tokens.hashToken(refreshToken);
    await this.tenant.drizzleTransactionFor({ orgId: claims.org_id, branchIds: [] }, async (tx) => {
      await tx
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(refreshTokens.revokedAt)));
    });
  }

  /** Re-scoped token for admin branch switching — never a re-login (UI-35). */
  async switchBranch(
    staffId: string,
    orgId: string,
    branchIds: string[],
    roleKeys: RoleKey[],
    targetBranchId: string,
  ): Promise<{ session_token: string; branch_id: string; expires_at: string }> {
    if (!branchIds.includes(targetBranchId)) {
      throw unauthorized('You are not assigned to this branch');
    }

    const assigned = await this.tenant.drizzleTransactionFor(
      { orgId, branchIds: [targetBranchId] },
      async (tx) => {
        const [row] = await tx
          .select({ branchId: staffBranchRoles.branchId })
          .from(staffBranchRoles)
          .where(
            and(
              eq(staffBranchRoles.staffId, staffId),
              eq(staffBranchRoles.branchId, targetBranchId),
            ),
          )
          .limit(1);
        return row !== undefined;
      },
    );
    if (!assigned) throw unauthorized('You are not assigned to this branch');

    const signed = await this.tokens.signStaffAccessToken({
      sub: staffId,
      org_id: orgId,
      branch_ids: [targetBranchId],
      role_keys: roleKeys,
    });
    return {
      session_token: signed.accessToken,
      branch_id: targetBranchId,
      expires_at: new Date(Date.now() + signed.expiresIn * 1000).toISOString(),
    };
  }

  async permissionsFor(orgId: string, roleKeys: readonly RoleKey[]): Promise<PermissionKey[]> {
    return [...(await this.roles.permissionsFor(orgId, roleKeys))];
  }

  private async issueSession(input: {
    staffId: string;
    orgId: string;
    branchIds: string[];
    roleKeys: RoleKey[];
    fullName: string;
    refreshToken: string;
  }): Promise<StaffSession> {
    const access = await this.tokens.signStaffAccessToken({
      sub: input.staffId,
      org_id: input.orgId,
      branch_ids: input.branchIds,
      role_keys: input.roleKeys,
    });
    const permissions = await this.permissionsFor(input.orgId, input.roleKeys);

    return {
      staff: {
        id: input.staffId,
        full_name: input.fullName,
        org_id: input.orgId,
        branch_ids: input.branchIds,
        role_keys: input.roleKeys,
      },
      access_token: access.accessToken,
      refresh_token: input.refreshToken,
      expires_in: access.expiresIn,
      permissions,
    };
  }

  private decoyHash(): Promise<string> {
    this.decoyHashPromise ??= argon2.hash('rms-decoy-password', { type: argon2.argon2id });
    return this.decoyHashPromise;
  }
}
