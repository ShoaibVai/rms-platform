import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
import QRCode from 'qrcode';
import { z } from 'zod';
import { asJsonObject, asI18n, money } from '../platform/money.js';
import { conflict, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { BranchCreateDto, BranchUpdateDto } from './dto/tenancy.dto.js';

const localeSchema = z.enum(['en', 'bn']);

/**
 * Tenancy / branch administration (MGT-10, ADR-004). Branch switching itself is a
 * re-scoped token issued by `auth/`, not a mutation here.
 */
@Injectable()
export class TenancyService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Tenancy facade for other modules: pricing/currency context needed to total an
   * order, without importing the Branch model elsewhere (ADR-001).
   */
  async orderContext(
    tx: Prisma.TransactionClient,
    orgId: string,
    branchId: string,
  ): Promise<{
    code: string;
    taxRate: PrismaNs.Decimal;
    serviceChargeRate: PrismaNs.Decimal;
    currency: string;
    timezone: string;
  }> {
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: branchId },
      select: { code: true, taxRate: true, serviceChargeRate: true, timezone: true },
    });
    const organization = await tx.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { currency: true },
    });
    return { ...branch, currency: organization.currency };
  }

  async listBranches(orgId: string): Promise<Array<Record<string, unknown>>> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.branch.findMany({ orderBy: { code: 'asc' } });
      return rows.map((row) => this.toBranch(row));
    });
  }

  async createBranch(
    orgId: string,
    dto: BranchCreateDto,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const exists = await tx.branch.findFirst({ where: { code: dto.code }, select: { id: true } });
      if (exists) {
        throw conflict(
          'branch-code-taken',
          'Branch code already used',
          `Code ${dto.code} is taken.`,
        );
      }

      const row = await tx.branch.create({
        data: {
          orgId,
          code: dto.code,
          name: dto.name,
          locale: localeSchema.safeParse(dto.locale).success ? dto.locale : 'en',
          timezone: dto.timezone ?? 'Asia/Dhaka',
          taxRate: new PrismaNs.Decimal(dto.tax_rate ?? '0.00'),
          serviceChargeRate: new PrismaNs.Decimal(dto.service_charge_rate ?? '0.00'),
          voicePersonaName: dto.voice_persona_name ?? null,
          voicePersonaAvatarUrl: dto.voice_persona_avatar_url ?? null,
          voiceConfig: (dto.voice_config ?? {}) as Prisma.InputJsonValue,
          address: (dto.address ?? {}) as Prisma.InputJsonValue,
        },
      });

      await this.audit.record(tx, {
        orgId,
        branchId: row.id,
        actorId,
        action: 'branch.created',
        entity: 'branches',
        entityId: row.id,
        after: this.toBranch(row) as Prisma.InputJsonValue,
      });

      return this.toBranch(row);
    });
  }

  async updateBranch(
    orgId: string,
    branchId: string,
    dto: BranchUpdateDto,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const before = await tx.branch.findFirst({ where: { id: branchId } });
      if (!before) throw notFound('Branch not found');

      const row = await tx.branch.update({
        where: { id: branchId },
        data: {
          ...(dto.code ? { code: dto.code } : {}),
          ...(dto.name ? { name: dto.name } : {}),
          ...(dto.locale ? { locale: dto.locale } : {}),
          ...(dto.timezone ? { timezone: dto.timezone } : {}),
          ...(dto.tax_rate ? { taxRate: new PrismaNs.Decimal(dto.tax_rate) } : {}),
          ...(dto.service_charge_rate
            ? { serviceChargeRate: new PrismaNs.Decimal(dto.service_charge_rate) }
            : {}),
          ...(dto.voice_persona_name !== undefined
            ? { voicePersonaName: dto.voice_persona_name }
            : {}),
          ...(dto.voice_persona_avatar_url !== undefined
            ? { voicePersonaAvatarUrl: dto.voice_persona_avatar_url }
            : {}),
          ...(dto.voice_config ? { voiceConfig: dto.voice_config as Prisma.InputJsonValue } : {}),
          ...(dto.address ? { address: dto.address as Prisma.InputJsonValue } : {}),
          ...(dto.is_active !== undefined ? { isActive: dto.is_active } : {}),
        },
      });

      await this.audit.record(tx, {
        orgId,
        branchId: row.id,
        actorId,
        action: 'branch.updated',
        entity: 'branches',
        entityId: row.id,
        before: this.toBranch(before) as Prisma.InputJsonValue,
        after: this.toBranch(row) as Prisma.InputJsonValue,
      });

      return this.toBranch(row);
    });
  }

  /**
   * MGT-16 / UI-31: printable QR sheet. Each table's QR encodes the guest URL
   * `{publicBaseUrl}/{branchCode}/{qrToken}`. Rendered as an SVG data URL so the admin
   * can download/print without extra infrastructure.
   */
  async qrSheet(input: {
    orgId: string;
    branchId: string;
    format: 'pdf' | 'png' | 'svg';
    publicBaseUrl: string;
  }): Promise<Record<string, unknown>> {
    const { branch, tables } = await this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const branch = await tx.branch.findFirst({ where: { id: input.branchId } });
        if (!branch) throw notFound('Branch not found');
        const tables = await tx.restaurantTable.findMany({
          where: { branchId: input.branchId },
          orderBy: { label: 'asc' },
        });
        return { branch, tables };
      },
    );

    const base = input.publicBaseUrl.replace(/\/+$/, '');
    const entries = await Promise.all(
      tables.map(async (table) => {
        const url = `${base}/${encodeURIComponent(branch.code)}/${encodeURIComponent(table.qrToken)}`;
        const svg = await QRCode.toString(url, { type: 'svg', margin: 1, width: 256 });
        return { table, url, svg };
      }),
    );

    const cellWidth = 320;
    const columns = 3;
    const rows = Math.ceil(entries.length / columns);
    const cells = entries
      .map((entry, index) => {
        const column = index % columns;
        const row = Math.floor(index / columns);
        const x = column * cellWidth + 20;
        const y = row * cellWidth + 20;
        const inner = entry.svg
          .replace(/<\?xml[^>]*\?>/i, '')
          .replace(
            /<svg([^>]*)width="[^"]*"([^>]*)height="[^"]*"/i,
            '<svg$1width="240"$2height="240"',
          );
        return `<g transform="translate(${x},${y})">${inner}<text x="120" y="270" font-family="sans-serif" font-size="20" text-anchor="middle">${this.escapeXml(entry.table.label)}</text></g>`;
      })
      .join('');

    const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${columns * cellWidth + 40}" height="${rows * cellWidth + 40}"><rect width="100%" height="100%" fill="#ffffff"/>${cells}</svg>`;
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(sheet, 'utf8').toString('base64')}`;

    return {
      branch_id: branch.id,
      format: input.format,
      url: dataUrl,
      tables: entries.map((entry) => ({
        table_id: entry.table.id,
        label: entry.table.label,
        qr_url: entry.url,
      })),
    };
  }

  private escapeXml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  private toBranch(row: {
    id: string;
    orgId: string;
    code: string;
    name: string;
    locale: string;
    timezone: string;
    taxRate: PrismaNs.Decimal;
    serviceChargeRate: PrismaNs.Decimal;
    voicePersonaName: string | null;
    voicePersonaAvatarUrl: string | null;
    voiceConfig: Prisma.JsonValue;
    menuVersion: bigint;
    address: Prisma.JsonValue;
    isActive: boolean;
  }): Record<string, unknown> {
    return {
      id: row.id,
      org_id: row.orgId,
      code: row.code,
      name: row.name,
      locale: localeSchema.safeParse(row.locale).success ? row.locale : 'en',
      timezone: row.timezone,
      tax_rate: money(row.taxRate),
      service_charge_rate: money(row.serviceChargeRate),
      voice_persona_name: row.voicePersonaName,
      voice_persona_avatar_url: row.voicePersonaAvatarUrl,
      voice_config: asJsonObject(row.voiceConfig),
      menu_version: Number(row.menuVersion),
      address: asJsonObject(row.address),
      is_active: row.isActive,
    };
  }

  /** Kept for callers that need localized branch copy (admin branch list). */
  branchName(branch: { nameI18n?: unknown; name: string }): string {
    const i18n = asI18n((branch.nameI18n ?? null) as Prisma.JsonValue);
    return i18n.en ?? branch.name;
  }
}
