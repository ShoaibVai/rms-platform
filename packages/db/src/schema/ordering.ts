import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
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
import { guestSessions, restaurantTables } from './floor.js';
import { menuItems, modifiers } from './menu.js';
import { guests, loyaltyAccounts } from './crm.js';
import { bigSerialPk, currency, money, timestamptz, uuidPk } from './_helpers.js';

/**
 * One order pipeline for qr/waiter/voice. Line snapshots are immutable;
 * ledgers (`order_events`, `loyalty_transactions`) are append-only.
 */
export const orders = pgTable(
  'orders',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    tableId: uuid('table_id').references(() => restaurantTables.id),
    guestSessionId: uuid('guest_session_id').references(() => guestSessions.id, {
      onDelete: 'set null',
    }),
    guestId: uuid('guest_id').references(() => guests.id, { onDelete: 'set null' }),
    orderNo: text('order_no').notNull(),
    businessDate: date('business_date', { mode: 'string' })
      .notNull()
      .default(sql`CURRENT_DATE`),
    channel: text('channel').notNull(),
    status: text('status').notNull().default('draft'),
    subtotal: money('subtotal').notNull().default('0'),
    taxAmount: money('tax_amount').notNull().default('0'),
    serviceCharge: money('service_charge').notNull().default('0'),
    discountAmount: money('discount_amount').notNull().default('0'),
    total: money('total').notNull().default('0'),
    currency: currency().notNull().default('BDT'),
    allergyFlags: text('allergy_flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    serverStaffId: uuid('server_staff_id').references(() => staffUsers.id),
    placedAt: timestamptz('placed_at'),
    firedAt: timestamptz('fired_at'),
    closedAt: timestamptz('closed_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_orders_business_day').on(t.branchId, t.businessDate, t.orderNo),
    index('idx_orders_branch_status')
      .on(t.branchId, t.status)
      .where(sql`${t.status} not in ('closed','voided')`),
    check('orders_channel_check', sql`${t.channel} in ('qr','waiter','voice')`),
    check(
      'orders_status_check',
      sql`${t.status} in ('draft','placed','fired','partially_ready','ready','served','closed','voided','unpaid')`,
    ),
    check('orders_total_check', sql`${t.total} >= 0`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuidPk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id),
    lineNo: integer('line_no').notNull(),
    nameSnapshot: text('name_snapshot').notNull(),
    unitPriceSnapshot: money('unit_price_snapshot').notNull(),
    qty: integer('qty').notNull(),
    status: text('status').notNull().default('pending'),
    station: text('station').notNull().default('expo'),
    notes: text('notes'),
    allergyCallout: text('allergy_callout'),
    /** Structured copy of the guest's flags, for analytics and reprint. */
    allergenSnapshot: text('allergen_snapshot')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    voidReason: text('void_reason'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_order_items_order_line').on(t.orderId, t.lineNo),
    index('idx_order_items_routing').on(t.orderId, t.station, t.status),
    check('order_items_qty_check', sql`${t.qty} > 0`),
    check(
      'order_items_status_check',
      sql`${t.status} in ('pending','fired','preparing','ready','served','voided')`,
    ),
  ],
);

export const orderItemModifiers = pgTable(
  'order_item_modifiers',
  {
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, {
        onDelete: 'cascade',
      }),
    modifierId: uuid('modifier_id')
      .notNull()
      .references(() => modifiers.id),
    nameSnapshot: text('name_snapshot').notNull(),
    priceDeltaSnapshot: money('price_delta_snapshot').notNull().default('0'),
  },
  (t) => [primaryKey({ columns: [t.orderItemId, t.modifierId] })],
);

export const orderEvents = pgTable(
  'order_events',
  {
    id: bigSerialPk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_order_events_order').on(t.orderId),
    index('idx_order_events_at').using('brin', t.occurredAt),
    check(
      'order_events_actor_type_check',
      sql`${t.actorType} in ('guest','staff','system','voice_agent')`,
    ),
  ],
);

export const managerApprovals = pgTable(
  'manager_approvals',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => staffUsers.id),
    approvedBy: uuid('approved_by').references(() => staffUsers.id),
    action: text('action').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('pending'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    decidedAt: timestamptz('decided_at'),
  },
  (t) => [
    index('idx_manager_approvals_branch_status').on(t.branchId, t.status),
    check(
      'manager_approvals_action_check',
      sql`${t.action} in ('void_item','comp_item','void_order','discount','reprint')`,
    ),
    check('manager_approvals_status_check', sql`${t.status} in ('pending','approved','rejected')`),
  ],
);

/** CUS-09 human escape hatch, now with source/priority/resolution telemetry. */
export const humanHelpRequests = pgTable(
  'human_help_requests',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    tableId: uuid('table_id')
      .notNull()
      .references(() => restaurantTables.id),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    voiceSessionId: uuid('voice_session_id'),
    source: text('source').notNull().default('guest'),
    priority: text('priority').notNull().default('normal'),
    reason: text('reason'),
    status: text('status').notNull().default('requested'),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    acknowledgedBy: uuid('acknowledged_by').references(() => staffUsers.id),
    acknowledgedAt: timestamptz('acknowledged_at'),
    resolvedAt: timestamptz('resolved_at'),
  },
  (t) => [
    index('idx_human_help_branch_status').on(t.branchId, t.status, t.requestedAt.desc()),
    check(
      'human_help_requests_status_check',
      sql`${t.status} in ('requested','acknowledged','resolved')`,
    ),
    check(
      'human_help_requests_source_check',
      sql`${t.source} in ('guest','voice','staff','kiosk')`,
    ),
    check('human_help_requests_priority_check', sql`${t.priority} in ('low','normal','urgent')`),
  ],
);

/** Points ledger; balance is derived. Moved here because it references orders. */
export const loyaltyTransactions = pgTable(
  'loyalty_transactions',
  {
    id: bigSerialPk(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id),
    accountId: uuid('account_id').notNull(),
    delta: integer('delta').notNull(),
    reason: text('reason').notNull(),
    orderId: uuid('order_id').references(() => orders.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'fk_loyalty_transactions_account',
      columns: [t.orgId, t.accountId],
      foreignColumns: [loyaltyAccounts.orgId, loyaltyAccounts.guestId],
    }).onDelete('cascade'),
    index('idx_loyalty_transactions_account').on(t.orgId, t.accountId),
  ],
);

export const reviews = pgTable(
  'reviews',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    guestId: uuid('guest_id').references(() => guests.id, { onDelete: 'set null' }),
    rating: integer('rating').notNull(),
    comment: text('comment'),
    channel: text('channel').notNull().default('in_app'),
    status: text('status').notNull().default('new'),
    recoveryNote: text('recovery_note'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_reviews_order')
      .on(t.orderId)
      .where(sql`${t.orderId} is not null`),
    index('idx_reviews_branch_created').on(t.branchId, t.createdAt.desc()),
    check('reviews_rating_check', sql`${t.rating} between 1 and 5`),
    check('reviews_channel_check', sql`${t.channel} in ('in_app','google','yelp','tripadvisor')`),
    check('reviews_status_check', sql`${t.status} in ('new','replied','recovered','closed')`),
  ],
);
