import { sql } from 'drizzle-orm';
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
import { branches, staffUsers } from './tenancy.js';
import { orders } from './ordering.js';
import { currency, money, timestamptz, uuidPk } from './_helpers.js';

/**
 * Merchant-owned static payment QR assets (TEC-03, CUS-04, ADR-009).
 * No gateway, no card data. Images are base64 data URLs capped at 96 KB
 * after client resize; the DB check is the last line of defense.
 */
export const branchPaymentMethods = pgTable(
  'branch_payment_methods',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    accountName: text('account_name'),
    accountNumber: text('account_number'),
    note: text('note'),
    qrImage: text('qr_image').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_branch_payment_methods_branch').on(t.branchId, t.sort),
    check('branch_payment_methods_qr_size_check', sql`length(${t.qrImage}) <= 131072`),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: uuidPk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    provider: text('provider').notNull(),
    providerRef: text('provider_ref'),
    method: text('method').notNull(),
    amount: money('amount').notNull(),
    tipAmount: money('tip_amount').notNull().default('0'),
    currency: currency().notNull().default('BDT'),
    status: text('status').notNull().default('pending'),
    receiptUrl: text('receipt_url'),
    customerReference: text('customer_reference'),
    claimedAt: timestamptz('claimed_at'),
    decidedBy: uuid('decided_by').references(() => staffUsers.id),
    decisionNote: text('decision_note'),
    capturedAt: timestamptz('captured_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_payments_provider_ref').on(t.provider, t.providerRef),
    index('idx_payments_order').on(t.orderId),
    index('idx_payments_branch_status').on(t.branchId, t.status),
    check('payments_method_check', sql`${t.method} in ('card','upi_qr','wallet','cash')`),
    check(
      'payments_status_check',
      sql`${t.status} in ('pending','authorized','captured','failed','refunded')`,
    ),
    check('payments_amount_check', sql`${t.amount} >= 0`),
    check('payments_tip_check', sql`${t.tipAmount} >= 0`),
  ],
);

export const billSplits = pgTable(
  'bill_splits',
  {
    id: uuidPk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    shareAmount: money('share_amount').notNull(),
    paymentId: uuid('payment_id').references(() => payments.id),
    status: text('status').notNull().default('pending'),
  },
  (t) => [
    index('idx_bill_splits_order').on(t.orderId),
    check('bill_splits_amount_check', sql`${t.shareAmount} > 0`),
    check('bill_splits_status_check', sql`${t.status} in ('pending','paid','failed')`),
  ],
);

/** Idempotent provider webhook inbox (ADR-007); gateways remain disabled. */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    payload: jsonb('payload').$type<unknown>().notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    receivedAt: timestamptz('received_at').notNull().defaultNow(),
    processedAt: timestamptz('processed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.eventId] }),
    index('idx_webhook_events_status').on(t.status, t.receivedAt),
    check('webhook_events_status_check', sql`${t.status} in ('pending','processed','failed')`),
  ],
);
