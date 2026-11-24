import { sql } from 'drizzle-orm';
import { check, date, pgTable, text, time, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { branches, roles, staffUsers } from './tenancy.js';
import { money, timestamptz, uuidPk } from './_helpers.js';

export const shifts = pgTable(
  'shifts',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffUsers.id),
    openedAt: timestamptz('opened_at').notNull().defaultNow(),
    closedAt: timestamptz('closed_at'),
    openingFloat: money('opening_float').notNull().default('0'),
    countedCash: money('counted_cash'),
    expectedCash: money('expected_cash'),
    cashVariance: money('cash_variance'),
    status: text('status').notNull().default('open'),
  },
  (t) => [check('shifts_status_check', sql`${t.status} in ('open','closed')`)],
);

export const timeEntries = pgTable('time_entries', {
  id: uuidPk(),
  staffId: uuid('staff_id')
    .notNull()
    .references(() => staffUsers.id),
  branchId: uuid('branch_id')
    .notNull()
    .references(() => branches.id),
  clockIn: timestamptz('clock_in').notNull(),
  clockOut: timestamptz('clock_out'),
});

export const schedules = pgTable(
  'schedules',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffUsers.id),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    startAt: time('start_at', { precision: 6 }).notNull(),
    endAt: time('end_at', { precision: 6 }).notNull(),
    roleId: uuid('role_id').references(() => roles.id),
  },
  (t) => [uniqueIndex('idx_schedules_branch_staff_date').on(t.branchId, t.staffId, t.workDate)],
);

export const tipPoolEntries = pgTable(
  'tip_pool_entries',
  {
    id: uuidPk(),
    shiftId: uuid('shift_id')
      .notNull()
      .references(() => shifts.id, { onDelete: 'cascade' }),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffUsers.id),
    amount: money('amount').notNull(),
  },
  (t) => [check('tip_pool_entries_amount_check', sql`${t.amount} >= 0`)],
);
