import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { branches, organizations } from './tenancy.js';
import { restaurantTables } from './floor.js';
import { citext, money, timestamptz, uuidPk } from './_helpers.js';

export const guests = pgTable(
  'guests',
  {
    id: uuidPk(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: citext('email'),
    phone: text('phone'),
    fullName: text('full_name'),
    segment: text('segment').notNull().default('new'),
    totalVisits: integer('total_visits').notNull().default(0),
    totalSpend: money('total_spend').notNull().default('0'),
    lastVisitAt: timestamptz('last_visit_at'),
    notes: text('notes'),
    consentContact: boolean('consent_contact').notNull().default(false),
    /** GDPR soft-delete marker: PII is purged, order rows stay attached (docs/security §5). */
    deletedAt: timestamptz('deleted_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_guests_org_email').on(t.orgId, t.email),
    uniqueIndex('idx_guests_org_phone').on(t.orgId, t.phone),
    index('idx_guests_org_segment').on(t.orgId, t.segment),
    index('idx_guests_org_deleted_at').on(t.orgId, t.deletedAt),
    check('guests_segment_check', sql`${t.segment} in ('new','regular','lapsed','vip')`),
  ],
);

export const reservations = pgTable(
  'reservations',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    guestId: uuid('guest_id').references(() => guests.id, { onDelete: 'set null' }),
    tableId: uuid('table_id').references(() => restaurantTables.id),
    partySize: integer('party_size').notNull(),
    slot: timestamptz('slot').notNull(),
    status: text('status').notNull().default('pending'),
    source: text('source').notNull().default('qr'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_reservations_table_slot')
      .on(t.branchId, t.tableId, t.slot)
      .where(sql`${t.status} in ('pending','confirmed') and ${t.tableId} is not null`),
    index('idx_reservations_branch_slot').on(t.branchId, t.slot),
    check(
      'reservations_status_check',
      sql`${t.status} in ('pending','confirmed','seated','no_show','cancelled')`,
    ),
    check('reservations_source_check', sql`${t.source} in ('qr','phone','whatsapp','walk_in')`),
  ],
);

/** One loyalty account per organization, not per guest (MGT-12, ADR-004). */
export const loyaltyAccounts = pgTable(
  'loyalty_accounts',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id),
    guestId: uuid('guest_id')
      .notNull()
      .references(() => guests.id, { onDelete: 'cascade' }),
    points: integer('points').notNull().default(0),
    tier: text('tier').notNull().default('bronze'),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.guestId] }),
    check('loyalty_accounts_tier_check', sql`${t.tier} in ('bronze','silver','gold')`),
  ],
);
