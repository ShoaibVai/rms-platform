import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { branches } from './tenancy.js';
import { guestSessions, restaurantTables } from './floor.js';
import { menuItems, modifiers } from './menu.js';
import { currency, money, rate, timestamptz, uuidPk } from './_helpers.js';

/**
 * Durable server-side cart (TEC-08, UI-10, UI-13).
 *
 * Postgres is the source of truth; Redis `rms:cart:{sessionId}` is a
 * read-through cache. Every mutation bumps `version` and writes a
 * `cart.updated` outbox event in the same transaction, so a tap and a voice
 * tool converge on the same state.
 */
export const cartDrafts = pgTable(
  'cart_drafts',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    guestSessionId: uuid('guest_session_id')
      .notNull()
      .references(() => guestSessions.id, {
        onDelete: 'cascade',
      }),
    tableId: uuid('table_id').references(() => restaurantTables.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('open'),
    version: integer('version').notNull().default(0),
    allergyFlags: text('allergy_flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    currency: currency().notNull().default('BDT'),
    taxRate: rate('tax_rate').notNull().default('0'),
    serviceChargeRate: rate('service_charge_rate').notNull().default('0'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('idx_cart_drafts_session').on(t.guestSessionId),
    index('idx_cart_drafts_branch_status').on(t.branchId, t.status),
    check(
      'cart_drafts_status_check',
      sql`${t.status} in ('open','converted','abandoned','expired')`,
    ),
  ],
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuidPk(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => cartDrafts.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id),
    lineNo: integer('line_no').notNull(),
    nameSnapshot: text('name_snapshot').notNull(),
    unitPriceSnapshot: money('unit_price_snapshot').notNull(),
    qty: integer('qty').notNull(),
    notes: text('notes'),
    station: text('station').notNull().default('expo'),
    status: text('status').notNull().default('active'),
    allergyCallout: text('allergy_callout'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_cart_items_cart_line').on(t.cartId, t.lineNo),
    index('idx_cart_items_cart_status').on(t.cartId, t.status),
    check('cart_items_qty_check', sql`${t.qty} > 0`),
    check('cart_items_status_check', sql`${t.status} in ('active','unavailable')`),
  ],
);

export const cartItemModifiers = pgTable(
  'cart_item_modifiers',
  {
    cartItemId: uuid('cart_item_id')
      .notNull()
      .references(() => cartItems.id, {
        onDelete: 'cascade',
      }),
    modifierId: uuid('modifier_id')
      .notNull()
      .references(() => modifiers.id),
    nameSnapshot: text('name_snapshot').notNull(),
    priceDeltaSnapshot: money('price_delta_snapshot').notNull().default('0'),
  },
  (t) => [primaryKey({ columns: [t.cartItemId, t.modifierId] })],
);
