import { sql } from 'drizzle-orm';
import { index, inet, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { organizations, staffUsers } from './tenancy.js';
import { bigSerialPk, timestamptz } from './_helpers.js';

export const orgSettings = pgTable(
  'org_settings',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').$type<unknown>().notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.key] })],
);

/**
 * Transactional outbox (ADR-003). Only `events/` writes this table, always in
 * the same transaction as the domain write. `id` is the replay cursor.
 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: bigSerialPk(),
    branchId: uuid('branch_id'),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: text('aggregate_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<unknown>().notNull(),
    traceparent: text('traceparent'),
    occurredAt: timestamptz('occurred_at').notNull().defaultNow(),
    publishedAt: timestamptz('published_at'),
  },
  (t) => [
    index('idx_outbox_pending')
      .on(t.id)
      .where(sql`${t.publishedAt} is null`),
    index('idx_outbox_occurred').on(t.occurredAt),
  ],
);

/** Append-only audit log; grants are tightened in a custom SQL migration. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigSerialPk(),
    orgId: uuid('org_id').notNull(),
    branchId: uuid('branch_id'),
    actorId: uuid('actor_id').references(() => staffUsers.id),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before').$type<unknown>(),
    after: jsonb('after').$type<unknown>(),
    ip: inet('ip'),
    requestId: text('request_id'),
    traceId: text('trace_id'),
    occurredAt: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_audit_entity').on(t.orgId, t.entity, t.entityId),
    index('idx_audit_at').using('brin', t.occurredAt),
  ],
);
