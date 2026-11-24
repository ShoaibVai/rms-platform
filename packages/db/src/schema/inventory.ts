import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { branches, organizations, staffUsers } from './tenancy.js';
import { menuItems } from './menu.js';
import { bigSerialPk, money, quantity, timestamptz, unitCost, uuidPk } from './_helpers.js';

export const suppliers = pgTable('suppliers', {
  id: uuidPk(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  contact: jsonb('contact').$type<Record<string, unknown>>().notNull().default({}),
});

export const ingredients = pgTable('ingredients', {
  id: uuidPk(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  supplierId: uuid('supplier_id').references(() => suppliers.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  unit: text('unit').notNull(),
  costPerUnit: unitCost('cost_per_unit').notNull().default('0'),
  isActive: boolean('is_active').notNull().default(true),
});

export const recipes = pgTable(
  'recipes',
  {
    id: uuidPk(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'cascade' }),
    yieldPortions: integer('yield_portions').notNull().default(1),
    isCurrent: boolean('is_current').notNull().default(true),
  },
  (t) => [
    uniqueIndex('idx_recipes_current_item')
      .on(t.menuItemId)
      .where(sql`${t.isCurrent}`),
  ],
);

export const recipeItems = pgTable(
  'recipe_items',
  {
    recipeId: uuid('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    ingredientId: uuid('ingredient_id')
      .notNull()
      .references(() => ingredients.id),
    qtyPerPortion: unitCost('qty_per_portion').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.recipeId, t.ingredientId] }),
    check('recipe_items_qty_check', sql`${t.qtyPerPortion} > 0`),
  ],
);

export const branchInventory = pgTable(
  'branch_inventory',
  {
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    ingredientId: uuid('ingredient_id')
      .notNull()
      .references(() => ingredients.id),
    qtyOnHand: quantity('qty_on_hand').notNull().default('0'),
    reorderLevel: quantity('reorder_level').notNull().default('0'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.ingredientId] })],
);

/**
 * Append-only inventory ledger. `fillfactor=90` and the BRIN index on
 * `occurred_at` are added by a custom SQL migration (Drizzle Kit cannot
 * express table storage parameters).
 */
export const inventoryMovements = pgTable(
  'inventory_movements',
  {
    id: bigSerialPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    ingredientId: uuid('ingredient_id')
      .notNull()
      .references(() => ingredients.id),
    delta: quantity('delta').notNull(),
    movementType: text('movement_type').notNull(),
    reference: jsonb('reference').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamptz('occurred_at').notNull().defaultNow(),
    staffId: uuid('staff_id').references(() => staffUsers.id),
  },
  (t) => [
    index('idx_inv_mov_branch_ing').on(t.branchId, t.ingredientId, t.occurredAt.desc()),
    index('idx_inv_mov_at').using('brin', t.occurredAt),
    check(
      'inventory_movements_type_check',
      sql`${t.movementType} in ('purchase','sale','waste','adjustment','transfer')`,
    ),
  ],
);

export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => suppliers.id),
    status: text('status').notNull().default('draft'),
    total: money('total').notNull().default('0'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    receivedAt: timestamptz('received_at'),
  },
  (t) => [
    check(
      'purchase_orders_status_check',
      sql`${t.status} in ('draft','sent','received','cancelled')`,
    ),
  ],
);

export const purchaseOrderItems = pgTable('purchase_order_items', {
  id: uuidPk(),
  poId: uuid('po_id')
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: 'cascade' }),
  ingredientId: uuid('ingredient_id')
    .notNull()
    .references(() => ingredients.id),
  qtyOrdered: quantity('qty_ordered').notNull(),
  qtyReceived: quantity('qty_received').notNull().default('0'),
  unitCost: numeric('unit_cost', { precision: 12, scale: 4 }).notNull(),
});
