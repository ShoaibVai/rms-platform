import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  branchMenuOverrides,
  branches,
  Decimal,
  eq,
  inArray,
  menuCategories,
  menuItemModifierGroups,
  menuItems,
  modifierGroups,
  modifiers,
  money,
  ne,
  or,
  sql,
} from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import { PREP_STATIONS, i18nTextSchema } from '@rms/shared-types';
import type { MenuItem, PrepStation, VoiceMenuContextItem } from '@rms/shared-types';
import { AppLogger } from '../platform/logger.service.js';
import { badRequest, forbidden, notFound, soldOut } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import type { BranchOverrideDto, MenuItemCreateDto, MenuItemUpdateDto } from './dto/menu.dto.js';

function stationOf(value: string): PrepStation {
  return (PREP_STATIONS as readonly string[]).includes(value) ? (value as PrepStation) : 'expo';
}

type MenuItemBaseRow = typeof menuItems.$inferSelect;
type OverrideRow = typeof branchMenuOverrides.$inferSelect;

interface ModifierRecord {
  id: string;
  nameI18n: Record<string, string>;
  priceDelta: string;
  isDefault: boolean;
}

interface ModifierGroupRecord {
  id: string;
  nameI18n: Record<string, string>;
  minSelect: number;
  maxSelect: number;
  isRequired: boolean;
  modifiers: ModifierRecord[];
}

/** The Prisma include/relation shape, rebuilt from explicit selects (ADR-011). */
type MenuItemRow = MenuItemBaseRow & {
  overrides: OverrideRow[];
  modifierGroups: Array<{ group: ModifierGroupRecord }>;
};

export interface EffectiveItem {
  row: MenuItemRow;
  override: OverrideRow | undefined;
  price: Decimal;
  isAvailable: boolean;
}

export interface ResolvedOrderLine {
  menuItemId: string;
  nameSnapshot: string;
  unitPrice: Decimal;
  qty: number;
  station: PrepStation;
  prepMinutes: number;
  notes: string | null;
  modifiers: Array<{ id: string; name: string; priceDelta: Decimal }>;
}

export interface OrderLineInput {
  menu_item_id: string;
  qty: number;
  modifier_ids: string[];
  notes?: string | null;
  /** Client line reference echoed in `sold_out_line_ids` (UI-18). */
  line_id?: string | null;
}

interface ModifierJoinRow {
  itemId: string;
  groupId: string;
  groupNameI18n: Record<string, string>;
  minSelect: number;
  maxSelect: number;
  isRequired: boolean;
  groupSort: number;
  modifierId: string | null;
  modifierNameI18n: Record<string, string> | null;
  priceDelta: string | null;
  isDefault: boolean | null;
  modifierSort: number | null;
}

/**
 * Menu bounded context (ADR-001). The effective menu is `menu_items ⨝
 * branch_menu_overrides`; the catalog is never copied per branch (ADR-004).
 *
 * `resolveForOrder` is the ordering module's only way to price and validate items,
 * so availability rules live in exactly one place. Numeric columns arrive as
 * decimal strings, so every calculation goes through `Decimal` (ADR-011).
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
    const price = new Decimal(override?.priceOverride ?? row.basePrice);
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [branch] = await tx
        .select({ menuVersion: branches.menuVersion })
        .from(branches)
        .where(eq(branches.id, branchId))
        .limit(1);
      if (!branch) throw notFound('Branch not found');

      const categories = await tx
        .select({
          id: menuCategories.id,
          nameI18n: menuCategories.nameI18n,
          parentId: menuCategories.parentId,
          sort: menuCategories.sort,
        })
        .from(menuCategories)
        .where(eq(menuCategories.isActive, true))
        .orderBy(asc(menuCategories.sort));

      const itemRows = await tx
        .select()
        .from(menuItems)
        .where(eq(menuItems.isActive, true))
        .orderBy(asc(menuItems.slug));
      const rows = await this.withRelations(tx, branchId, itemRows);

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
          name: category.nameI18n,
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [branch] = await tx
        .select({ menuVersion: branches.menuVersion })
        .from(branches)
        .where(eq(branches.id, branchId))
        .limit(1);
      if (!branch) throw notFound('Branch not found');

      const itemRows = await tx
        .select()
        .from(menuItems)
        .where(eq(menuItems.isActive, true))
        .orderBy(asc(menuItems.slug));
      const rows = await this.withRelations(tx, branchId, itemRows);

      const items = rows.map((row) => {
        const effective = this.evaluate(row);
        const name = row.nameI18n;
        const modifiers = row.modifierGroups
          .flatMap(({ group }) => group.modifiers)
          .slice(0, 3)
          .map((modifier) => {
            const names = modifier.nameI18n;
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
      name: item.row.nameI18n,
      description: item.row.descriptionI18n,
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [itemRow] = await tx
        .select()
        .from(menuItems)
        .where(and(eq(menuItems.id, itemId), eq(menuItems.isActive, true)))
        .limit(1);
      if (!itemRow) throw notFound('Menu item not found');
      const [row] = await this.withRelations(tx, branchId, [itemRow]);
      if (!row) throw notFound('Menu item not found');
      const effective = this.evaluate(row);
      if (effective.override?.isHidden) throw notFound('Menu item not found');

      return {
        item: this.toMenuItem(effective),
        modifier_groups: row.modifierGroups.map(({ group }) => ({
          id: group.id,
          name: group.nameI18n,
          min_select: group.minSelect,
          max_select: group.maxSelect,
          is_required: group.isRequired,
          modifiers: group.modifiers.map((modifier) => ({
            id: modifier.id,
            name: modifier.nameI18n,
            price_delta: money(modifier.priceDelta),
            is_default: modifier.isDefault,
          })),
        })),
      };
    });
  }

  /** CUS-14 quick replies. Ranking by real popularity arrives with reports (MGT-09). */
  async getSuggestions(orgId: string, branchId: string, limit = 8): Promise<{ items: MenuItem[] }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const itemRows = await tx
        .select()
        .from(menuItems)
        .where(eq(menuItems.isActive, true))
        .orderBy(asc(menuItems.prepMinutes), asc(menuItems.slug))
        .limit(limit * 3);
      const rows = await this.withRelations(tx, branchId, itemRows);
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const like = `%${query}%`;
      const itemRows = await tx
        .select()
        .from(menuItems)
        .where(
          and(
            eq(menuItems.isActive, true),
            or(
              sql`${menuItems.slug} ilike ${like}`,
              sql`(${menuItems.nameI18n}->>'en') like ${like}`,
              sql`(${menuItems.nameI18n}->>'bn') like ${like}`,
              sql`${query.toLowerCase()} = any(${menuItems.dietaryTags})`,
            ),
          ),
        )
        .orderBy(asc(menuItems.slug))
        .limit(limit * 2);
      const rows = await this.withRelations(tx, branchId, itemRows);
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
    tx: Transaction,
    orgId: string,
    branchId: string,
    lines: OrderLineInput[],
  ): Promise<ResolvedOrderLine[]> {
    if (lines.length === 0) throw badRequest('An order needs at least one line');

    const ids = [...new Set(lines.map((line) => line.menu_item_id))];
    const itemRows = await tx
      .select()
      .from(menuItems)
      .where(and(inArray(menuItems.id, ids), eq(menuItems.isActive, true)));
    const rows = await this.withRelations(tx, branchId, itemRows);
    const byId = new Map(rows.map((row) => [row.id, row]));

    // Validate availability for the whole submission first: the conflict must
    // name every unavailable line (UI-18), not just the first one we hit.
    for (const line of lines) {
      if (!byId.has(line.menu_item_id)) throw notFound('Menu item not found');
    }
    const unavailable = lines.filter((line) => {
      const row = byId.get(line.menu_item_id);
      return row !== undefined && !this.evaluate(row).isAvailable;
    });
    if (unavailable.length > 0) {
      const first = byId.get(unavailable[0]?.menu_item_id ?? '');
      if (first) {
        const suggestions = await this.suggestAlternatives(
          tx,
          branchId,
          first.categoryId,
          first.id,
        );
        throw soldOut(
          `${first.nameI18n.en ?? first.slug} was just 86'd`,
          suggestions,
          unavailable.flatMap((line) => (line.line_id ? [line.line_id] : [])),
        );
      }
    }

    const resolved: ResolvedOrderLine[] = [];
    for (const line of lines) {
      const row = byId.get(line.menu_item_id);
      if (!row) throw notFound('Menu item not found');
      const effective = this.evaluate(row);

      const selected = new Set(line.modifier_ids);
      const chosenModifiers: ResolvedOrderLine['modifiers'] = [];
      for (const { group } of row.modifierGroups) {
        const chosen = group.modifiers.filter((modifier) => selected.has(modifier.id));
        if (chosen.length < group.minSelect) {
          throw badRequest(
            `Choose at least ${group.minSelect} option(s) in ${group.nameI18n.en ?? group.id}`,
          );
        }
        if (chosen.length > group.maxSelect) {
          throw badRequest(
            `Choose at most ${group.maxSelect} option(s) in ${group.nameI18n.en ?? group.id}`,
          );
        }
        for (const modifier of chosen) {
          chosenModifiers.push({
            id: modifier.id,
            name: modifier.nameI18n.en ?? modifier.id,
            priceDelta: new Decimal(modifier.priceDelta),
          });
        }
      }

      const allowedModifierIds = new Set(
        row.modifierGroups.flatMap(({ group }) => group.modifiers.map((modifier) => modifier.id)),
      );
      const unknown = [...selected].filter((id) => !allowedModifierIds.has(id));
      if (unknown.length > 0) throw badRequest('Unknown modifier for this item');

      const unitPrice = chosenModifiers.reduce(
        (total, modifier) => total.add(modifier.priceDelta),
        new Decimal(effective.price),
      );

      resolved.push({
        menuItemId: row.id,
        nameSnapshot: row.nameI18n.en ?? row.slug,
        unitPrice,
        qty: line.qty,
        station: stationOf(row.prepStation),
        prepMinutes: row.prepMinutes,
        notes: line.notes ?? null,
        modifiers: chosenModifiers,
      });
    }

    return resolved;
  }

  private async suggestAlternatives(
    tx: Transaction,
    branchId: string,
    categoryId: string,
    excludeItemId: string,
  ): Promise<string[]> {
    const itemRows = await tx
      .select()
      .from(menuItems)
      .where(
        and(
          eq(menuItems.categoryId, categoryId),
          ne(menuItems.id, excludeItemId),
          eq(menuItems.isActive, true),
        ),
      )
      .orderBy(asc(menuItems.basePrice))
      .limit(6);
    const candidates = await this.withRelations(tx, branchId, itemRows);
    return candidates
      .map((candidate) => this.evaluate(candidate))
      .filter((candidate) => candidate.isAvailable)
      .slice(0, 3)
      .map((candidate) => candidate.row.id);
  }

  /**
   * Explicit relation load: overrides + modifier groups in two ordered queries,
   * then assembled in memory. Drizzle has no `include`, and two tx queries must
   * never run concurrently (ADR-011).
   */
  private async withRelations(
    tx: Transaction,
    branchId: string,
    items: MenuItemBaseRow[],
  ): Promise<MenuItemRow[]> {
    if (items.length === 0) return [];
    const ids = items.map((item) => item.id);

    const overrideRows = await tx
      .select()
      .from(branchMenuOverrides)
      .where(
        and(
          eq(branchMenuOverrides.branchId, branchId),
          inArray(branchMenuOverrides.menuItemId, ids),
        ),
      );

    const groupRows: ModifierJoinRow[] = await tx
      .select({
        itemId: menuItemModifierGroups.menuItemId,
        groupId: modifierGroups.id,
        groupNameI18n: modifierGroups.nameI18n,
        minSelect: modifierGroups.minSelect,
        maxSelect: modifierGroups.maxSelect,
        isRequired: modifierGroups.isRequired,
        groupSort: menuItemModifierGroups.sort,
        modifierId: modifiers.id,
        modifierNameI18n: modifiers.nameI18n,
        priceDelta: modifiers.priceDelta,
        isDefault: modifiers.isDefault,
        modifierSort: modifiers.sort,
      })
      .from(menuItemModifierGroups)
      .innerJoin(modifierGroups, eq(menuItemModifierGroups.groupId, modifierGroups.id))
      .leftJoin(modifiers, eq(modifiers.groupId, modifierGroups.id))
      .where(inArray(menuItemModifierGroups.menuItemId, ids))
      .orderBy(asc(menuItemModifierGroups.sort), asc(modifiers.sort));

    const groupsByItem = new Map<string, Map<string, ModifierGroupRecord>>();
    for (const row of groupRows) {
      let groups = groupsByItem.get(row.itemId);
      if (!groups) {
        groups = new Map();
        groupsByItem.set(row.itemId, groups);
      }
      let group = groups.get(row.groupId);
      if (!group) {
        group = {
          id: row.groupId,
          nameI18n: row.groupNameI18n,
          minSelect: row.minSelect,
          maxSelect: row.maxSelect,
          isRequired: row.isRequired,
          modifiers: [],
        };
        groups.set(row.groupId, group);
      }
      if (row.modifierId && row.modifierNameI18n) {
        group.modifiers.push({
          id: row.modifierId,
          nameI18n: row.modifierNameI18n,
          priceDelta: row.priceDelta ?? '0',
          isDefault: row.isDefault ?? false,
        });
      }
    }

    const overridesByItem = new Map<string, OverrideRow[]>();
    for (const override of overrideRows) {
      const list = overridesByItem.get(override.menuItemId) ?? [];
      list.push(override);
      overridesByItem.set(override.menuItemId, list);
    }

    return items.map((item) => ({
      ...item,
      overrides: overridesByItem.get(item.id) ?? [],
      modifierGroups: [...(groupsByItem.get(item.id)?.values() ?? [])].map((group) => ({
        group,
      })),
    }));
  }

  // -------------------------------------------------------------------------
  // Admin (MGT-16)
  // -------------------------------------------------------------------------

  async listItems(orgId: string): Promise<Array<Record<string, unknown>>> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.select().from(menuItems).orderBy(asc(menuItems.slug));
      return rows.map((row) => this.toAdminItem(row));
    });
  }

  private toAdminItem(row: MenuItemBaseRow): Record<string, unknown> {
    return {
      id: row.id,
      org_id: row.orgId,
      category_id: row.categoryId,
      slug: row.slug,
      name_i18n: row.nameI18n,
      description_i18n: row.descriptionI18n,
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

    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const [category] = await tx
        .select({ id: menuCategories.id })
        .from(menuCategories)
        .where(eq(menuCategories.id, dto.category_id))
        .limit(1);
      if (!category) throw badRequest('category_id does not belong to this organization');

      const [row] = await tx
        .insert(menuItems)
        .values({
          orgId,
          categoryId: dto.category_id,
          slug: dto.slug,
          nameI18n: dto.name_i18n,
          descriptionI18n: dto.description_i18n ?? {},
          imageUrl: dto.image_url ?? null,
          basePrice: dto.base_price,
          dietaryTags: dto.dietary_tags ?? [],
          allergens: dto.allergens ?? [],
          prepStation: dto.prep_station,
          prepMinutes: dto.prep_minutes,
          isActive: dto.is_active ?? true,
        })
        .returning();
      if (!row) throw new Error('menu item insert returned no row');

      await this.audit.recordDrizzle(tx, {
        orgId,
        actorId,
        action: 'menu.item_created',
        entity: 'menu_items',
        entityId: row.id,
        after: this.toAdminItem(row),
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

    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const [before] = await tx.select().from(menuItems).where(eq(menuItems.id, itemId)).limit(1);
      if (!before) throw notFound('Menu item not found');

      if (dto.category_id) {
        const [category] = await tx
          .select({ id: menuCategories.id })
          .from(menuCategories)
          .where(eq(menuCategories.id, dto.category_id))
          .limit(1);
        if (!category) throw badRequest('category_id does not belong to this organization');
      }

      const [row] = await tx
        .update(menuItems)
        .set({
          ...(dto.category_id ? { categoryId: dto.category_id } : {}),
          ...(dto.slug ? { slug: dto.slug } : {}),
          ...(dto.name_i18n ? { nameI18n: dto.name_i18n } : {}),
          ...(dto.description_i18n ? { descriptionI18n: dto.description_i18n } : {}),
          ...(dto.image_url !== undefined ? { imageUrl: dto.image_url } : {}),
          ...(dto.base_price ? { basePrice: dto.base_price } : {}),
          ...(dto.dietary_tags ? { dietaryTags: dto.dietary_tags } : {}),
          ...(dto.allergens ? { allergens: dto.allergens } : {}),
          ...(dto.prep_station ? { prepStation: dto.prep_station } : {}),
          ...(dto.prep_minutes !== undefined ? { prepMinutes: dto.prep_minutes } : {}),
          ...(dto.is_active !== undefined ? { isActive: dto.is_active } : {}),
        })
        .where(eq(menuItems.id, itemId))
        .returning();
      if (!row) throw notFound('Menu item not found');

      await this.audit.recordDrizzle(tx, {
        orgId,
        actorId,
        action: 'menu.item_updated',
        entity: 'menu_items',
        entityId: row.id,
        before: this.toAdminItem(before),
        after: this.toAdminItem(row),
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [item] = await tx.select().from(menuItems).where(eq(menuItems.id, itemId)).limit(1);
      if (!item) throw notFound('Menu item not found');

      const [before] = await tx
        .select()
        .from(branchMenuOverrides)
        .where(
          and(
            eq(branchMenuOverrides.branchId, branchId),
            eq(branchMenuOverrides.menuItemId, itemId),
          ),
        )
        .limit(1);

      const values = {
        branchId,
        menuItemId: itemId,
        priceOverride: dto.price_override ?? null,
        isAvailable: dto.is_available,
        isHidden: dto.is_hidden,
        availableCount: dto.available_count ?? null,
      };
      const [row] = await tx
        .insert(branchMenuOverrides)
        .values(values)
        .onConflictDoUpdate({
          target: [branchMenuOverrides.branchId, branchMenuOverrides.menuItemId],
          set: {
            priceOverride: values.priceOverride,
            isAvailable: values.isAvailable,
            isHidden: values.isHidden,
            availableCount: values.availableCount,
          },
        })
        .returning();
      if (!row) throw new Error('menu override upsert returned no row');

      const available =
        dto.is_available &&
        !dto.is_hidden &&
        (dto.available_count === null ||
          dto.available_count === undefined ||
          dto.available_count > 0);

      if (!available) {
        const suggestions = await this.suggestAlternatives(tx, branchId, item.categoryId, item.id);
        await this.outbox.appendDrizzle(tx, {
          aggregateType: 'menu_item',
          aggregateId: itemId,
          eventType: 'item.sold_out',
          branchId,
          payload: {
            menu_item_id: itemId,
            name: item.nameI18n.en ?? item.slug,
            suggestions,
          },
        });
      } else {
        await this.outbox.appendDrizzle(tx, {
          aggregateType: 'menu_item',
          aggregateId: itemId,
          eventType: 'item.restored',
          branchId,
          payload: { menu_item_id: itemId },
        });
      }

      await this.audit.recordDrizzle(tx, {
        orgId,
        branchId,
        actorId,
        action: 'menu.override_set',
        entity: 'branch_menu_overrides',
        entityId: `${branchId}:${itemId}`,
        before: before ?? undefined,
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [branch] = await tx
        .update(branches)
        .set({ menuVersion: sql`${branches.menuVersion} + 1` })
        .where(eq(branches.id, branchId))
        .returning({ id: branches.id, menuVersion: branches.menuVersion });
      if (!branch) throw notFound('Branch not found');
      const menuVersion = Number(branch.menuVersion);

      await this.outbox.appendDrizzle(tx, {
        aggregateType: 'branch',
        aggregateId: branchId,
        eventType: 'menu.published',
        branchId,
        payload: { branch_id: branchId, menu_version: menuVersion },
      });

      await this.audit.recordDrizzle(tx, {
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
