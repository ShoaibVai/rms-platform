import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { branches, staffUsers } from './tenancy.js';
import { orders } from './ordering.js';
import { timestamptz, uuidPk } from './_helpers.js';

/**
 * KOT / receipt print ledger (OPS-09, UI-25). The worker owns status
 * transitions; staff can see per-ticket printer state and reprint history.
 */
export const printJobs = pgTable(
  'print_jobs',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    station: text('station'),
    status: text('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    printerTarget: text('printer_target'),
    payloadHash: text('payload_hash'),
    requestedBy: uuid('requested_by').references(() => staffUsers.id, { onDelete: 'set null' }),
    error: text('error'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    printedAt: timestamptz('printed_at'),
  },
  (t) => [
    index('idx_print_jobs_branch_created').on(t.branchId, t.createdAt.desc()),
    index('idx_print_jobs_status_created').on(t.status, t.createdAt),
    check('print_jobs_kind_check', sql`${t.kind} in ('kot_new','kot_add','kot_reprint','receipt')`),
    check(
      'print_jobs_status_check',
      sql`${t.status} in ('queued','printing','printed','partial','failed','skipped')`,
    ),
  ],
);
