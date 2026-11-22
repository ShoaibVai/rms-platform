import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
import { PREP_STATIONS, i18nTextSchema } from '@rms/shared-types';
import type { MenuItem, PrepStation, VoiceMenuContextItem } from '@rms/shared-types';
import { AppLogger } from '../platform/logger.service.js';
import { asI18n, money } from '../platform/money.js';
import { badRequest, forbidden, notFound, soldOut } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import type { BranchOverrideDto, MenuItemCreateDto, MenuItemUpdateDto } from './dto/menu.dto.js';

function stationOf(value: string): PrepStation {
  return (PREP_STATIONS as readonly string[]).includes(value) ? (value as PrepStation) : 'expo';
}

const menuInclude = (branchId: string) =>
  ({
    overrides: { where: { branchId } },
    modifierGroups: {
      orderBy: { sort: 'asc' },
      include: {
        group: {
          include: { modifiers: { orderBy: { sort: 'asc' } } },
        },
      },
    },
  }) satisfies Prisma.MenuItemInclude;

type MenuItemRow = Prisma.MenuItemGetPayload<{ include: ReturnType<typeof menuInclude> }>;
type OverrideRow = MenuItemRow['overrides'][number];

export interface EffectiveItem {
  row: MenuItemRow;
  override: OverrideRow | undefined;
  price: PrismaNs.Decimal;
  isAvailable: boolean;
}

export interface ResolvedOrderLine {
  menuItemId: string;
  nameSnapshot: string;
  unitPrice: PrismaNs.Decimal;
  qty: number;
  station: PrepStation;
  prepMinutes: number;
  notes: string | null;
  modifiers: Array<{ id: string; name: string; priceDelta: PrismaNs.Decimal }>;
}

export interface OrderLineInput {
  menu_item_id: string;
  qty: number;
  modifier_ids: string[];
  notes?: string | null;
}

/**
 * Menu bounded context (ADR-001). The effective menu is `menu_items ⨝
 * branch_menu_overrides`; the catalog is never copied per branch (ADR-004).
 *
 * `resolveForOrder` is the ordering module's only way to price and validate items,
 * so availability rules live in exactly one place.
 */
@Injectable()
export class MenuService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly logger: AppLogger,
  ) {}

  private evaluate(row: MenuItemRow): EffectiveItem {
    const override = row.overrides[0];
    const price = override?.priceOverride ?? row.basePrice;
    const countLeft = override?.availableCount;
    const isAvailable =
      row.isActive &&
      (override?.isAvailable ?? true) &&
      !(override?.isHidden ?? false) &&
      (countLeft === null || countLeft === undefined || countLeft > 0);
    return { row, override, price, isAvailable };
  }

  async getMenu(
    orgId: string,
    branchId: string,
  ): Promise<{
    branch_id: string;
    menu_version: number;
    categories: Array<{
      id: string;
      name: Record<string, string>;
      parent_id: string | null;
      sort: number;
    }>;
    items: MenuItem[];
    etag: string;
  }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [branch, categories, rows] = await Promise.all([
        tx.branch.findUniqueOrThrow({ where: { id: branchId }, select: { menuVersion: true } }),
        tx.menuCategory.findMany({
          where: { isActive: true },
          orderBy: { sort: 'asc' },
          select: { id: true, nameI18n: true, parentId: true, sort: true },
        }),
        tx.menuItem.findMany({
          where: { isActive: true },
          include: menuInclude(branchId),
          orderBy: { slug: 'asc' },
        }),
      ]);

      const menuVersion = Number(branch.menuVersion);
      const items = rows
        .map((row) => this.evaluate(row))
        .filter((item) => item.isAvailable)
        .map((item) => this.toMenuItem(item));

      return {
        branch_id: branchId,
        menu_version: menuVersion,
        categories: categories.map((category) => ({
          id: category.id,
          name: asI18n(category.nameI18n),
          parent_id: category.parentId,
          sort: category.sort,
        })),
        items,
        etag: `"menu:v${menuVersion}"`,
      };
    });
  }

  /**
   * Compact menu for the voice agent's system prompt (docs/architecture/04 §3.1):
   * id, localized name, price, dietary tags, allergens, top-3 modifiers and the
   * sold-out flag. Includes unavailable items so the agent can explain an 86.
   */
  async getVoiceMenuContext(
    orgId: string,
    branchId: string,
    locale: string,
  ): Promise<{ menu_version: number; items: VoiceMenuContextItem[] }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [branch, rows] = await Promise.all([
        tx.branch.findUniqueOrThrow({ where: { id: branchId }, select: { menuVersion: true } }),
        tx.menuItem.findMany({
          where: { isActive: true },
          include: menuInclude(branchId),
          orderBy: { slug: 'asc' },
        }),
      ]);

      const items = rows.map((row) => {
        const effective = this.evaluate(row);
        const name = asI18n(row.nameI18n);
        const modifiers = row.modifierGroups
          .flatMap(({ group }) => group.modifiers)
          .slice(0, 3)
          .map((modifier) => {
            const names = asI18n(modifier.nameI18n);
            return {
              id: modifier.id,
              name: names[locale] ?? names.en ?? modifier.id,
              price_delta: money(modifier.priceDelta),
            };
          });

        return {
          id: row.id,
          name: name[locale] ?? name.en ?? row.slug,
          price: money(effective.price),
          dietary_tags: row.dietaryTags,
          allergens: row.allergens,
          top_modifiers: modifiers,
          required_modifier_count: row.modifierGroups.filter(({ group }) => group.minSelect > 0)
            .length,
          sold_out: !effective.isAvailable,
        } satisfies VoiceMenuContextItem;
      });

      return { menu_version: Number(branch.menuVersion), items };
    });
  }

  private toMenuItem(item: EffectiveItem): MenuItem {
    return {
      id: item.row.id,
      category_id: item.row.categoryId,
      slug: item.row.slug,
      name: asI18n(item.row.nameI18n),
      description: asI18n(item.row.descriptionI18n),
      image_url: item.row.imageUrl,
      price: money(item.price),
      dietary_tags: item.row.dietaryTags,
      allergens: item.row.allergens,
      prep_station: stationOf(item.row.prepStation),
      is_available: item.isAvailable,
    };
  }

  async getItem(
    itemId: string,
    orgId: string,
    branchId: string,
  ): Promise<{
    item: MenuItem;
    modifier_groups: Array<{
      id: string;
      name: Record<string, string>;
      min_select: number;
      max_select: number;
      is_required: boolean;
      modifiers: Array<{
        id: string;
        name: Record<string, string>;
        price_delta: string;
        is_default: boolean;
      }>;
    }>;
  }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const row = await tx.menuItem.findFirst({
        where: { id: itemId, isActive: true },
        include: menuInclude(branchId),
      });
      if (!row) throw notFound('Menu item not found');
      const effective = this.evaluate(row);
      if (effective.override?.isHidden) throw notFound('Menu item not found');

      return {
        item: this.toMenuItem(effective),
        modifier_groups: row.modifierGroups.map(({ group }) => ({
          id: group.id,
          name: asI18n(group.nameI18n),
          min_select: group.minSelect,
          max_select: group.maxSelect,
          is_required: group.isRequired,
          modifiers: group.modifiers.map((modifier) => ({
            id: modifier.id,
            name: asI18n(modifier.nameI18n),
            price_delta: money(modifier.priceDelta),
            is_default: modifier.isDefault,
          })),
        })),
      };
    });
  }

  /** CUS-14 quick replies. Ranking by real popularity arrives with reports (MGT-09). */
  async getSuggestions(orgId: string, branchId: string, limit = 8): Promise<{ items: MenuItem[] }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx.menuItem.findMany({
        where: { isActive: true },
        include: menuInclude(branchId),
        orderBy: [{ prepMinutes: 'asc' }, { slug: 'asc' }],
        take: limit * 3,
      });
      return {
        items: rows
          .map((row) => this.evaluate(row))
          .filter((item) => item.isAvailable)
          .slice(0, limit)
          .map((item) => this.toMenuItem(item)),
      };
    });
  }

  /** Voice tool: menu search scoped to the session's branch (ADR-005). */
  async search(
    orgId: string,
    branchId: string,
    query: string,
    limit = 10,
  ): Promise<{ items: MenuItem[] }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx.menuItem.findMany({
        where: {
          isActive: true,
          OR: [
            { slug: { contains: query, mode: 'insensitive' } },
            { nameI18n: { path: ['en'], string_contains: query } },
            { nameI18n: { path: ['bn'], string_contains: query } },
            { dietaryTags: { has: query.toLowerCase() } },
          ],
        },
        include: menuInclude(branchId),
        orderBy: { slug: 'asc' },
        take: limit * 2,
      });
      return {
        items: rows
          .map((row) => this.evaluate(row))
          .filter((item) => item.isAvailable)
          .slice(0, limit)
          .map((item) => this.toMenuItem(item)),
      };
    });
  }

  /**
   * Single availability/pricing gate for order creation.
   * Throws `409 sold-out` with replacements (UI-18) or `400` for invalid modifiers.
   */
  async resolveForOrder(
    tx: Prisma.TransactionClient,
    orgId: string,
    branchId: string,
    lines: OrderLineInput[],
  ): Promise<ResolvedOrderLine[]> {
    if (lines.length === 0) throw badRequest('An order needs at least one line');

    const ids = [...new Set(lines.map((line) => line.menu_item_id))];
    const rows = await tx.menuItem.findMany({
      where: { id: { in: ids }, isActive: true },
      include: menuInclude(branchId),
    });
    const byId = new Map(rows.map((row) => [row.id, row]));

    const resolved: ResolvedOrderLine[] = [];
    for (const line of lines) {
      const row = byId.get(line.menu_item_id);
      if (!row) throw notFound('Menu item not found');
      const effective = this.evaluate(row);
      if (!effective.isAvailable) {
        const suggestions = await this.suggestAlternatives(tx, branchId, row.categoryId, row.id);
        throw soldOut(`${asI18n(row.nameI18n).en ?? row.slug} was just 86'd`, suggestions);
      }

      const selected = new Set(line.modifier_ids);
      const modifiers: ResolvedOrderLine['modifiers'] = [];
      for (const { group } of row.modifierGroups) {
        const chosen = group.modifiers.filter((modifier) => selected.has(modifier.id));
        if (chosen.length < group.minSelect) {
          throw badRequest(
            `Choose at least ${group.minSelect} option(s) in ${asI18n(group.nameI18n).en ?? group.id}`,
          );
        }
        if (chosen.length > group.maxSelect) {
          throw badRequest(
            `Choose at most ${group.maxSelect} option(s) in ${asI18n(group.nameI18n).en ?? group.id}`,
          );
        }
        for (const modifier of chosen) {
          modifiers.push({
            id: modifier.id,
            name: asI18n(modifier.nameI18n).en ?? modifier.id,
            priceDelta: modifier.priceDelta,
          });
        }
      }

      const allowedModifierIds = new Set(
        row.modifierGroups.flatMap(({ group }) => group.modifiers.map((modifier) => modifier.id)),
      );
      const unknown = [...selected].filter((id) => !allowedModifierIds.has(id));
      if (unknown.length > 0) throw badRequest('Unknown modifier for this item');

      const unitPrice = modifiers.reduce(
        (total, modifier) => total.add(modifier.priceDelta),
        new PrismaNs.Decimal(effective.price),
      );

      resolved.push({
        menuItemId: row.id,
        nameSnapshot: asI18n(row.nameI18n).en ?? row.slug,
        unitPrice,
        qty: line.qty,
        station: stationOf(row.prepStation),
        prepMinutes: row.prepMinutes,
        notes: line.notes ?? null,
        modifiers,
      });
    }

    return resolved;
  }

  private async suggestAlternatives(
    tx: Prisma.TransactionClient,
    branchId: string,
    categoryId: string,
    excludeItemId: string,
  ): Promise<string[]> {
    const candidates = await tx.menuItem.findMany({
      where: { categoryId, id: { not: excludeItemId }, isActive: true },
      include: menuInclude(branchId),
      orderBy: { basePrice: 'asc' },
      take: 6,
    });
    return candidates
      .map((candidate) => this.evaluate(candidate))
      .filter((candidate) => candidate.isAvailable)
      .slice(0, 3)
      .map((candidate) => candidate.row.id);
  }

  // -------------------------------------------------------------------------
  // Admin (MGT-16)
  // -------------------------------------------------------------------------

  async listItems(orgId: string): Promise<Array<Record<string, unknown>>> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.menuItem.findMany({ orderBy: { slug: 'asc' } });
      return rows.map((row) => this.toAdminItem(row));
    });
  }

  private toAdminItem(row: {
    id: string;
    orgId: string;
    categoryId: string;
    slug: string;
    nameI18n: Prisma.JsonValue;
    descriptionI18n: Prisma.JsonValue;
    imageUrl: string | null;
    basePrice: PrismaNs.Decimal;
    dietaryTags: string[];
    allergens: string[];
    prepStation: string;
    prepMinutes: number;
    isActive: boolean;
  }): Record<string, unknown> {
    return {
      id: row.id,
      org_id: row.orgId,
      category_id: row.categoryId,
      slug: row.slug,
      name_i18n: asI18n(row.nameI18n),
      description_i18n: asI18n(row.descriptionI18n),
      image_url: row.imageUrl,
      base_price: money(row.basePrice),
      dietary_tags: row.dietaryTags,
      allergens: row.allergens,
      prep_station: stationOf(row.prepStation),
      prep_minutes: row.prepMinutes,
      is_active: row.isActive,
    };
  }

  async createItem(
    orgId: string,
    dto: MenuItemCreateDto,
    actorId: string | null,
  ): Promise<Record<string, unknown>> {
    this.assertI18n(dto.name_i18n, 'name_i18n');
    if (dto.description_i18n) this.assertI18n(dto.description_i18n, 'description_i18n');

    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const category = await tx.menuCategory.findFirst({
        where: { id: dto.category_id },
        select: { id: true },
      });
      if (!category) throw badRequest('category_id does not belong to this organization');

      const row = await tx.menuItem.create({
        data: {
          orgId,
          categoryId: dto.category_id,
          slug: dto.slug,
          nameI18n: dto.name_i18n,
          descriptionI18n: dto.description_i18n ?? {},
          imageUrl: dto.image_url ?? null,
          basePrice: new PrismaNs.Decimal(dto.base_price),
          dietaryTags: dto.dietary_tags ?? [],
          allergens: dto.allergens ?? [],
          prepStation: dto.prep_station,
          prepMinutes: dto.prep_minutes,
          isActive: dto.is_active ?? true,
        },
      });

      await this.audit.record(tx, {
        orgId,
        actorId,
        action: 'menu.item_created',
        entity: 'menu_items',
        entityId: row.id,
        after: this.toAdminItem(row) as Prisma.InputJsonValue,
      });

      return this.toAdminItem(row);
    });
  }

  async updateItem(
    itemId: string,
    orgId: string,
    dto: MenuItemUpdateDto,
    actorId: string | null,
  ): Promise<Record<string, unknown>> {
    if (dto.name_i18n) this.assertI18n(dto.name_i18n, 'name_i18n');
    if (dto.description_i18n) this.assertI18n(dto.description_i18n, 'description_i18n');

    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const before = await tx.menuItem.findFirst({ where: { id: itemId } });
      if (!before) throw notFound('Menu item not found');

      if (dto.category_id) {
        const category = await tx.menuCategory.findFirst({
          where: { id: dto.category_id },
          select: { id: true },
        });
        if (!category) throw badRequest('category_id does not belong to this organization');
      }

      const row = await tx.menuItem.update({
        where: { id: itemId },
        data: {
          ...(dto.category_id ? { categoryId: dto.category_id } : {}),
          ...(dto.slug ? { slug: dto.slug } : {}),
          ...(dto.name_i18n ? { nameI18n: dto.name_i18n } : {}),
          ...(dto.description_i18n ? { descriptionI18n: dto.description_i18n } : {}),
          ...(dto.image_url !== undefined ? { imageUrl: dto.image_url } : {}),
          ...(dto.base_price ? { basePrice: new PrismaNs.Decimal(dto.base_price) } : {}),
          ...(dto.dietary_tags ? { dietaryTags: dto.dietary_tags } : {}),
          ...(dto.allergens ? { allergens: dto.allergens } : {}),
          ...(dto.prep_station ? { prepStation: dto.prep_station } : {}),
          ...(dto.prep_minutes !== undefined ? { prepMinutes: dto.prep_minutes } : {}),
          ...(dto.is_active !== undefined ? { isActive: dto.is_active } : {}),
        },
      });

      await this.audit.record(tx, {
        orgId,
        actorId,
        action: 'menu.item_updated',
        entity: 'menu_items',
        entityId: row.id,
        before: this.toAdminItem(before) as Prisma.InputJsonValue,
        after: this.toAdminItem(row) as Prisma.InputJsonValue,
      });

      return this.toAdminItem(row);
    });
  }

  /**
   * Price / availability override for one branch (86'ing). Emits `item.sold_out`
   * or `item.restored` so guest menus and voice sessions react immediately (CUS-02).
   */
  async putOverride(
    branchId: string,
    itemId: string,
    orgId: string,
    dto: BranchOverrideDto,
    actorId: string | null,
  ): Promise<Record<string, unknown>> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const item = await tx.menuItem.findFirst({ where: { id: itemId } });
      if (!item) throw notFound('Menu item not found');

      const before = await tx.branchMenuOverride.findUnique({
        where: { branchId_menuItemId: { branchId, menuItemId: itemId } },
      });

      const row = await tx.branchMenuOverride.upsert({
        where: { branchId_menuItemId: { branchId, menuItemId: itemId } },
        create: {
          branchId,
          menuItemId: itemId,
          priceOverride:
            dto.price_override === null || dto.price_override === undefined
              ? null
              : new PrismaNs.Decimal(dto.price_override),
          isAvailable: dto.is_available,
          isHidden: dto.is_hidden,
          availableCount: dto.available_count ?? null,
        },
        update: {
          priceOverride:
            dto.price_override === null || dto.price_override === undefined
              ? null
              : new PrismaNs.Decimal(dto.price_override),
          isAvailable: dto.is_available,
          isHidden: dto.is_hidden,
          availableCount: dto.available_count ?? null,
        },
      });

      const available =
        dto.is_available &&
        !dto.is_hidden &&
        (dto.available_count === null ||
          dto.available_count === undefined ||
          dto.available_count > 0);

      if (!available) {
        const suggestions = await this.suggestAlternatives(tx, branchId, item.categoryId, item.id);
        await this.outbox.append(tx, {
          aggregateType: 'menu_item',
          aggregateId: itemId,
          eventType: 'item.sold_out',
          branchId,
          payload: {
            menu_item_id: itemId,
            name: asI18n(item.nameI18n).en ?? item.slug,
            suggestions,
          },
        });
      } else {
        await this.outbox.append(tx, {
          aggregateType: 'menu_item',
          aggregateId: itemId,
          eventType: 'item.restored',
          branchId,
          payload: { menu_item_id: itemId },
        });
      }

      await this.audit.record(tx, {
        orgId,
        branchId,
        actorId,
        action: 'menu.override_set',
        entity: 'branch_menu_overrides',
        entityId: `${branchId}:${itemId}`,
        before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: {
          price_override: row.priceOverride === null ? null : money(row.priceOverride),
          is_available: row.isAvailable,
          is_hidden: row.isHidden,
          available_count: row.availableCount,
        },
      });

      return {
        branch_id: branchId,
        menu_item_id: itemId,
        price_override: row.priceOverride === null ? null : money(row.priceOverride),
        is_available: row.isAvailable,
        is_hidden: row.isHidden,
        available_count: row.availableCount,
        updated_at: row.updatedAt.toISOString(),
      };
    });
  }

  async publish(
    branchId: string,
    orgId: string,
    actorId: string | null,
  ): Promise<{ branch_id: string; menu_version: number }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const branch = await tx.branch.update({
        where: { id: branchId },
        data: { menuVersion: { increment: 1 } },
        select: { id: true, menuVersion: true },
      });
      const menuVersion = Number(branch.menuVersion);

      await this.outbox.append(tx, {
        aggregateType: 'branch',
        aggregateId: branchId,
        eventType: 'menu.published',
        branchId,
        payload: { branch_id: branchId, menu_version: menuVersion },
      });

      await this.audit.record(tx, {
        orgId,
        branchId,
        actorId,
        action: 'menu.published',
        entity: 'branches',
        entityId: branchId,
        after: { menu_version: menuVersion },
      });

      this.logger.log({ branchId, menuVersion }, 'menu published');
      return { branch_id: branchId, menu_version: menuVersion };
    });
  }

  private assertI18n(value: Record<string, string>, field: string): void {
    const parsed = i18nTextSchema.safeParse(value);
    if (!parsed.success) {
      throw badRequest(`${field} must be a { locale: text } dictionary`, {
        errors: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
  }

  /** Guard against a branch id outside the verified branch scope. */
  assertBranchScope(branchId: string, branchIds: string[]): void {
    if (!branchIds.includes(branchId)) throw forbidden('Branch is outside your token scope');
  }
}
