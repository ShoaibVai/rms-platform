import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, rolePermissions, roles as rolesTable } from '@rms/db/drizzle';
import { Redis } from 'ioredis';
import type { PermissionKey, RoleKey } from '@rms/shared-types';
import { REDIS } from '../config/tokens.js';
import { TenantService } from '../platform/tenant.service.js';

const CACHE_TTL_SECONDS = 60;

/**
 * Resolves the effective permission set for an org + role combination.
 *
 * Tokens carry `role_keys` only (TEC-09); permissions stay org-configurable, so they
 * are read from `role_permissions` and cached briefly in Redis. A revoked permission
 * therefore takes effect within 60 s, and RLS still guards the data immediately.
 */
@Injectable()
export class RolesService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly tenant: TenantService,
  ) {}

  async permissionsFor(orgId: string, roleKeys: readonly RoleKey[]): Promise<Set<PermissionKey>> {
    if (roleKeys.length === 0) return new Set();

    const cacheKey = `rms:perms:${orgId}:${[...roleKeys].sort().join(',')}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return new Set(JSON.parse(cached) as PermissionKey[]);

    const rows = await this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, (tx) =>
      tx
        .select({ permissionId: rolePermissions.permissionId })
        .from(rolesTable)
        .innerJoin(rolePermissions, eq(rolePermissions.roleId, rolesTable.id))
        .where(and(eq(rolesTable.orgId, orgId), inArray(rolesTable.key, [...roleKeys]))),
    );

    const permissions = [...new Set(rows.map((row) => row.permissionId))] as PermissionKey[];

    await this.redis.set(cacheKey, JSON.stringify(permissions), 'EX', CACHE_TTL_SECONDS);
    return new Set(permissions);
  }
}
