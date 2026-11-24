import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_KEYS } from '@rms/shared-types';
import type { PermissionKey } from '@rms/shared-types';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';

interface RoleMatrixRow {
  id: string;
  role: string;
  name: string;
  permissions: PermissionKey[];
}

/** SCR-17 / UI-32: settings, role matrix and integration status. */
@Injectable()
export class SettingsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  async listSettings(orgId: string): Promise<{ settings: Array<{ key: string; value: unknown }> }> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.orgSetting.findMany({ where: { orgId }, orderBy: { key: 'asc' } });
      return { settings: rows.map((row) => ({ key: row.key, value: row.value })) };
    });
  }

  async putSetting(input: {
    orgId: string;
    staffId: string;
    key: string;
    value: unknown;
  }): Promise<{ key: string; value: unknown }> {
    return this.tenant.transactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const row = await tx.orgSetting.upsert({
        where: { orgId_key: { orgId: input.orgId, key: input.key } },
        create: { orgId: input.orgId, key: input.key, value: input.value as never },
        update: { value: input.value as never },
      });
      await this.audit.record(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'admin',
        action: 'setting.updated',
        entity: 'org_settings',
        entityId: `${input.orgId}:${input.key}`,
        after: { value: input.value as Prisma.InputJsonValue },
      });
      return { key: row.key, value: row.value };
    });
  }

  async rbacMatrix(
    orgId: string,
  ): Promise<{ roles: RoleMatrixRow[]; permissions: PermissionKey[] }> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const roles = await tx.role.findMany({
        where: { orgId },
        orderBy: { key: 'asc' },
        include: { rolePermissions: true },
      });
      return {
        roles: roles.map((role) => ({
          id: role.id,
          role: role.key,
          name: role.name,
          permissions: role.rolePermissions
            .map((entry) => entry.permissionId)
            .filter((key): key is PermissionKey =>
              (PERMISSION_KEYS as readonly string[]).includes(key),
            ),
        })),
        permissions: [...PERMISSION_KEYS],
      };
    });
  }

  async putRolePermissions(input: {
    orgId: string;
    staffId: string;
    roleId: string;
    permissions: PermissionKey[];
  }): Promise<{ roles: RoleMatrixRow[]; permissions: PermissionKey[] }> {
    await this.tenant.transactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const role = await tx.role.findFirst({ where: { id: input.roleId, orgId: input.orgId } });
      if (!role) throw notFound('Role not found');
      const unknown = input.permissions.filter(
        (key) => !(PERMISSION_KEYS as readonly string[]).includes(key),
      );
      if (unknown.length > 0) throw badRequest(`Unknown permissions: ${unknown.join(', ')}`);

      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      if (input.permissions.length > 0) {
        await tx.rolePermission.createMany({
          data: input.permissions.map((permissionId) => ({
            roleId: role.id,
            permissionId,
          })),
          skipDuplicates: true,
        });
      }
      await this.audit.record(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'admin',
        action: 'rbac.role_permissions_updated',
        entity: 'roles',
        entityId: role.id,
        after: { role: role.key, permissions: input.permissions },
      });
    });
    return this.rbacMatrix(input.orgId);
  }

  async integrations(
    orgId: string,
    branchId: string,
  ): Promise<{
    integrations: Array<{
      provider: string;
      kind: 'payment' | 'voice' | 'messaging' | 'storage';
      status: 'configured' | 'missing' | 'error';
      last_checked_at: string;
    }>;
  }> {
    const now = new Date().toISOString();
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [branch, paymentMethods] = await Promise.all([
        tx.branch.findUniqueOrThrow({ where: { id: branchId } }),
        tx.branchPaymentMethod.count({ where: { branchId, isActive: true } }),
      ]);
      const voiceConfigured =
        Boolean(branch.voicePersonaName) && Object.keys(branch.voiceConfig as object).length > 0;
      const emailConfigured = Boolean(process.env.EMAIL_WEBHOOK_URL || process.env.SMTP_URL);
      const whatsappConfigured = Boolean(
        process.env.WHATSAPP_API_URL && process.env.WHATSAPP_API_TOKEN,
      );
      const storageConfigured = Boolean(process.env.S3_ENDPOINT && process.env.S3_BUCKET);

      return {
        integrations: [
          {
            provider: 'merchant_qr',
            kind: 'payment',
            status: paymentMethods > 0 ? 'configured' : 'missing',
            last_checked_at: now,
          },
          {
            provider: 'cash',
            kind: 'payment',
            status: 'configured',
            last_checked_at: now,
          },
          {
            provider: 'voice',
            kind: 'voice',
            status: voiceConfigured ? 'configured' : 'missing',
            last_checked_at: now,
          },
          {
            provider: 'email',
            kind: 'messaging',
            status: emailConfigured ? 'configured' : 'missing',
            last_checked_at: now,
          },
          {
            provider: 'whatsapp',
            kind: 'messaging',
            status: whatsappConfigured ? 'configured' : 'missing',
            last_checked_at: now,
          },
          {
            provider: 'object_storage',
            kind: 'storage',
            status: storageConfigured ? 'configured' : 'missing',
            last_checked_at: now,
          },
        ],
      };
    });
  }

  /** SCR-17 / CUS-03: non-sensitive guest info (WiFi, rewards) from org settings. */
  async guestInfo(
    orgId: string,
    branchId: string,
  ): Promise<{
    wifi_ssid: string | null;
    wifi_password: string | null;
    rewards_note: string | null;
    games_enabled: boolean;
    persona_name: string | null;
    persona_avatar_url: string | null;
    greeting: string | null;
  }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [rows, branch] = await Promise.all([
        tx.orgSetting.findMany({
          where: {
            orgId,
            key: {
              in: ['guest.wifi_ssid', 'guest.wifi_password', 'guest.rewards_note', 'guest.games'],
            },
          },
        }),
        tx.branch.findUniqueOrThrow({
          where: { id: branchId },
          select: { name: true, voicePersonaName: true, voicePersonaAvatarUrl: true, locale: true },
        }),
      ]);
      const byKey = new Map(rows.map((row) => [row.key, row.value]));
      const text = (key: string): string | null =>
        typeof byKey.get(key) === 'string' ? (byKey.get(key) as string) : null;
      const persona = branch.voicePersonaName;
      return {
        wifi_ssid: text('guest.wifi_ssid'),
        wifi_password: text('guest.wifi_password'),
        rewards_note: text('guest.rewards_note'),
        games_enabled: byKey.get('guest.games') !== false,
        persona_name: persona,
        persona_avatar_url: branch.voicePersonaAvatarUrl,
        greeting: persona
          ? branch.locale === 'bn'
            ? `আসসালামু আলাইকুম! আমি ${persona}, আপনার টেবিলের ওয়েটার।`
            : `Hello! I'm ${persona}, your waiter for this table.`
          : null,
      };
    });
  }

  /** Seed defaults for a role that has no explicit matrix yet (read-only helper). */
  defaultsFor(role: string): readonly PermissionKey[] {
    const key = role as keyof typeof DEFAULT_ROLE_PERMISSIONS;
    return DEFAULT_ROLE_PERMISSIONS[key] ?? [];
  }
}
