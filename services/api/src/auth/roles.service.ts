import { Inject, Injectable } from '@nestjs/common';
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

    const roles = await this.tenant.transactionFor({ orgId, branchIds: [] }, (tx) =>
      tx.role.findMany({
        where: { orgId, key: { in: [...roleKeys] } },
        select: { rolePermissions: { select: { permissionId: true } } },
      }),
    );

    const permissions = [
      ...new Set(roles.flatMap((role) => role.rolePermissions.map((rp) => rp.permissionId))),
    ] as PermissionKey[];

    await this.redis.set(cacheKey, JSON.stringify(permissions), 'EX', CACHE_TTL_SECONDS);
    return new Set(permissions);
  }
}
