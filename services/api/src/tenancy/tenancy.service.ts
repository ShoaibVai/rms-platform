import QRCode from 'qrcode';
import { z } from 'zod';
import {
  asI18n,
  asJsonObject,
  asc,
  branches,
  decimal,
  eq,
  money,
  organizations,
  restaurantTables,
} from '@rms/db/drizzle';
import type { Decimal, Transaction } from '@rms/db/drizzle';
import { conflict, notFound } from '../platform/problems.js';
import type { TenantService } from '../platform/tenant.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { BranchCreateDto, BranchUpdateDto } from './dto/tenancy.dto.js';

const localeSchema = z.enum(['en', 'bn']);

/**
 * Tenancy / branch administration (MGT-10, ADR-004). Branch switching itself is a
 * re-scoped token issued by `auth/`, not a mutation here.
 */
export class TenancyService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Tenancy facade for other modules: pricing/currency context needed to total an
   * order, without importing the Branch model elsewhere (ADR-001, ADR-011).
   */
  async orderContext(
    tx: Transaction,
    orgId: string,
    branchId: string,
  ): Promise<{
    code: string;
    taxRate: Decimal;
    serviceChargeRate: Decimal;
    currency: string;
    timezone: string;
  }> {
    const [branch] = await tx
      .select({
        code: branches.code,
        taxRate: branches.taxRate,
        serviceChargeRate: branches.serviceChargeRate,
        timezone: branches.timezone,
      })
      .from(branches)
      .where(eq(branches.id, branchId))
      .limit(1);
    if (!branch) throw notFound('Branch not found');

    const [organization] = await tx
      .select({ currency: organizations.currency })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (!organization) throw notFound('Organization not found');

    return {
      code: branch.code,
      taxRate: decimal(branch.taxRate),
      serviceChargeRate: decimal(branch.serviceChargeRate),
      timezone: branch.timezone,
      currency: organization.currency,
    };
  }

  async listBranches(orgId: string): Promise<Array<Record<string, unknown>>> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.select().from(branches).orderBy(asc(branches.code));
      return rows.map((row) => this.toBranch(row));
    });
  }

  async createBranch(
    orgId: string,
    dto: BranchCreateDto,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const [exists] = await tx
        .select({ id: branches.id })
        .from(branches)
        .where(eq(branches.code, dto.code))
        .limit(1);
      if (exists) {
        throw conflict(
          'branch-code-taken',
          'Branch code already used',
          `Code ${dto.code} is taken.`,
        );
      }

      const [row] = await tx
        .insert(branches)
        .values({
          orgId,
          code: dto.code,
          name: dto.name,
          locale: localeSchema.safeParse(dto.locale).success ? (dto.locale as string) : 'en',
          timezone: dto.timezone ?? 'Asia/Dhaka',
          taxRate: dto.tax_rate ?? '0.00',
          serviceChargeRate: dto.service_charge_rate ?? '0.00',
          voicePersonaName: dto.voice_persona_name ?? null,
          voicePersonaAvatarUrl: dto.voice_persona_avatar_url ?? null,
          voiceConfig: dto.voice_config ?? {},
          address: dto.address ?? {},
        })
        .returning();
      if (!row) throw new Error('branch insert returned no row');

      await this.audit.recordDrizzle(tx, {
        orgId,
        branchId: row.id,
        actorId,
        action: 'branch.created',
        entity: 'branches',
        entityId: row.id,
        after: this.toBranch(row),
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [before] = await tx.select().from(branches).where(eq(branches.id, branchId)).limit(1);
      if (!before) throw notFound('Branch not found');

      const [row] = await tx
        .update(branches)
        .set({
          ...(dto.code ? { code: dto.code } : {}),
          ...(dto.name ? { name: dto.name } : {}),
          ...(dto.locale ? { locale: dto.locale } : {}),
          ...(dto.timezone ? { timezone: dto.timezone } : {}),
          ...(dto.tax_rate ? { taxRate: dto.tax_rate } : {}),
          ...(dto.service_charge_rate ? { serviceChargeRate: dto.service_charge_rate } : {}),
          ...(dto.voice_persona_name !== undefined
            ? { voicePersonaName: dto.voice_persona_name }
            : {}),
          ...(dto.voice_persona_avatar_url !== undefined
            ? { voicePersonaAvatarUrl: dto.voice_persona_avatar_url }
            : {}),
          ...(dto.voice_config ? { voiceConfig: dto.voice_config } : {}),
          ...(dto.address ? { address: dto.address } : {}),
          ...(dto.is_active !== undefined ? { isActive: dto.is_active } : {}),
        })
        .where(eq(branches.id, branchId))
        .returning();
      if (!row) throw notFound('Branch not found');

      await this.audit.recordDrizzle(tx, {
        orgId,
        branchId: row.id,
        actorId,
        action: 'branch.updated',
        entity: 'branches',
        entityId: row.id,
        before: this.toBranch(before),
        after: this.toBranch(row),
      });

      return this.toBranch(row);
    });
  }

  /**
   * MGT-16 / UI-31: printable QR sheet. Each table's QR encodes the guest URL
   * `{guestBaseUrl}?table={qrToken}` — the same `?table=` bootstrap the guest PWA
   * reads (SCR-01) — rendered as an SVG data URL so the admin can download/print
   * without extra infrastructure. `guestBaseUrl` comes from the request origin
   * (`hono/public-url.ts`), so the sheet works on whatever domain is hosted.
   */
  async qrSheet(input: {
    orgId: string;
    branchId: string;
    format: 'pdf' | 'png' | 'svg';
    guestBaseUrl: string;
  }): Promise<Record<string, unknown>> {
    const { branch, tables } = await this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [branch] = await tx
          .select()
          .from(branches)
          .where(eq(branches.id, input.branchId))
          .limit(1);
        if (!branch) throw notFound('Branch not found');
        const tables = await tx
          .select()
          .from(restaurantTables)
          .where(eq(restaurantTables.branchId, input.branchId))
          .orderBy(asc(restaurantTables.label));
        return { branch, tables };
      },
    );

    const base = input.guestBaseUrl.replace(/\/+$/, '');
    const entries = await Promise.all(
      tables.map(async (table) => {
        const url = `${base}/?table=${encodeURIComponent(table.qrToken)}`;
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
    taxRate: string;
    serviceChargeRate: string;
    voicePersonaName: string | null;
    voicePersonaAvatarUrl: string | null;
    voiceConfig: Record<string, unknown>;
    menuVersion: number;
    address: Record<string, unknown>;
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
    const i18n = asI18n(branch.nameI18n ?? null);
    return i18n.en ?? branch.name;
  }
}
