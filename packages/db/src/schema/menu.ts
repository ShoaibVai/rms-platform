import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { branches, organizations, staffUsers } from './tenancy.js';
import { citext, money, timestamptz, uuidPk } from './_helpers.js';

/** Menu catalog is org-scoped; availability/price overrides are branch-scoped. */
export const menuCategories = pgTable('menu_categories', {
  id: uuidPk(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id').references((): AnyPgColumn => menuCategories.id, {
    onDelete: 'cascade',
  }),
  nameI18n: jsonb('name_i18n').$type<Record<string, string>>().notNull(),
  sort: integer('sort').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
});

export const menuItems = pgTable(
  'menu_items',
  {
    id: uuidPk(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => menuCategories.id),
    slug: citext('slug').notNull(),
    nameI18n: jsonb('name_i18n').$type<Record<string, string>>().notNull(),
    descriptionI18n: jsonb('description_i18n')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    imageUrl: text('image_url'),
    basePrice: money('base_price').notNull(),
    dietaryTags: text('dietary_tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    allergens: text('allergens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    prepStation: text('prep_station').notNull().default('expo'),
    prepMinutes: integer('prep_minutes').notNull().default(10),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_menu_items_org_slug').on(t.orgId, t.slug),
    index('idx_menu_items_category').on(t.categoryId),
    check('menu_items_base_price_check', sql`${t.basePrice} >= 0`),
    check(
      'menu_items_prep_station_check',
      sql`${t.prepStation} in ('grill','fry','cold','bar','pastry','expo')`,
    ),
  ],
);

export const modifierGroups = pgTable('modifier_groups', {
  id: uuidPk(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  nameI18n: jsonb('name_i18n').$type<Record<string, string>>().notNull(),
  minSelect: integer('min_select').notNull().default(0),
  maxSelect: integer('max_select').notNull().default(1),
  isRequired: boolean('is_required').notNull().default(false),
});

/**
 * Modifier-level allergens/dietary tags are required for CUS-08: a sauce can
 * contain dairy even when the dish row does not. `is_available` supports
 * branch-level modifier 86 without deleting the catalog row.
 */
export const modifiers = pgTable('modifiers', {
  id: uuidPk(),
  groupId: uuid('group_id')
    .notNull()
    .references(() => modifierGroups.id, { onDelete: 'cascade' }),
  nameI18n: jsonb('name_i18n').$type<Record<string, string>>().notNull(),
  priceDelta: money('price_delta').notNull().default('0'),
  dietaryTags: text('dietary_tags')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  allergens: text('allergens')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  isAvailable: boolean('is_available').notNull().default(true),
  isDefault: boolean('is_default').notNull().default(false),
  sort: integer('sort').notNull().default(0),
});

export const menuItemModifierGroups = pgTable(
  'menu_item_modifier_groups',
  {
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id')
      .notNull()
      .references(() => modifierGroups.id, { onDelete: 'cascade' }),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.menuItemId, t.groupId] })],
);

/**
 * Effective menu = menu_items ⨝ branch_menu_overrides.
 * CUS-02: 86-ing flips `isAvailable`/`availableCount` and records who/when.
 */
export const branchMenuOverrides = pgTable(
  'branch_menu_overrides',
  {
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'cascade' }),
    priceOverride: money('price_override'),
    isAvailable: boolean('is_available').notNull().default(true),
    isHidden: boolean('is_hidden').notNull().default(false),
    availableCount: integer('available_count'),
    soldOutAt: timestamptz('sold_out_at'),
    soldOutBy: uuid('sold_out_by').references(() => staffUsers.id, { onDelete: 'set null' }),
    restoredAt: timestamptz('restored_at'),
    reason: text('reason'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.branchId, t.menuItemId] }),
    index('idx_branch_menu_overrides_unavailable')
      .on(t.branchId)
      .where(sql`${t.isAvailable} = false`),
  ],
);
