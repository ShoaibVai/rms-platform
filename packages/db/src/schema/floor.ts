import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { branches } from './tenancy.js';
import { createdAt, timestamptz, uuidPk } from './_helpers.js';

/** Floor plan and tables (MGT-04, UI-30). */
export const floorZones = pgTable('floor_zones', {
  id: uuidPk(),
  branchId: uuid('branch_id')
    .notNull()
    .references(() => branches.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  sort: integer('sort').notNull().default(0),
});

export const restaurantTables = pgTable(
  'restaurant_tables',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    zoneId: uuid('zone_id').references(() => floorZones.id, { onDelete: 'set null' }),
    label: text('label').notNull(),
    seats: integer('seats').notNull().default(2),
    shape: text('shape').notNull().default('square'),
    x: integer('x').notNull().default(0),
    y: integer('y').notNull().default(0),
    status: text('status').notNull().default('available'),
    qrToken: text('qr_token').notNull(),
  },
  (t) => [
    uniqueIndex('idx_restaurant_tables_branch_label').on(t.branchId, t.label),
    uniqueIndex('idx_restaurant_tables_qr_token').on(t.qrToken),
    check(
      'restaurant_tables_status_check',
      sql`${t.status} in ('available','occupied','reserved','dirty','blocked')`,
    ),
  ],
);

/**
 * Anonymous guest session (CUS-01). `token` stores a hash of the signed token,
 * never the raw bearer value. `status`/`ended_at` make the table-session
 * lifecycle explicit; the table status remains the invalidation trigger.
 */
export const guestSessions = pgTable(
  'guest_sessions',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    tableId: uuid('table_id').references(() => restaurantTables.id, { onDelete: 'set null' }),
    token: text('token').notNull(),
    locale: text('locale').notNull().default('en'),
    status: text('status').notNull().default('open'),
    endedAt: timestamptz('ended_at'),
    closeReason: text('close_reason'),
    createdAt: createdAt(),
    lastSeenAt: timestamptz('last_seen_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_guest_sessions_token').on(t.token),
    index('idx_guest_sessions_branch_table_status').on(t.branchId, t.tableId, t.status),
    check('guest_sessions_status_check', sql`${t.status} in ('open','closed','expired')`),
  ],
);
