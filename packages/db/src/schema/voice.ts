import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { branches } from './tenancy.js';
import { guestSessions, restaurantTables } from './floor.js';
import { bigSerialPk, money, timestamptz, uuidPk } from './_helpers.js';

/**
 * Voice telemetry (MGT-18). Raw audio is never persisted; transcripts are
 * retained per branch policy. Snapshots make historical funnel reports stable.
 */
export const voiceSessions = pgTable(
  'voice_sessions',
  {
    id: uuidPk(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id),
    tableId: uuid('table_id').references(() => restaurantTables.id),
    guestSessionId: uuid('guest_session_id').references(() => guestSessions.id, {
      onDelete: 'set null',
    }),
    locale: text('locale').notNull(),
    personaName: text('persona_name'),
    llmModel: text('llm_model'),
    outcome: text('outcome'),
    dropOffStage: text('drop_off_stage'),
    handoffReason: text('handoff_reason'),
    turnCount: integer('turn_count').notNull().default(0),
    sttConfidenceAvg: numeric('stt_confidence_avg', { precision: 4, scale: 3 }),
    firstAudioMs: integer('first_audio_ms'),
    totalLatencyMs: integer('total_latency_ms'),
    ordersPlaced: integer('orders_placed').notNull().default(0),
    cartValue: money('cart_value').notNull().default('0'),
    startedAt: timestamptz('started_at').notNull().defaultNow(),
    endedAt: timestamptz('ended_at'),
    consentRecording: boolean('consent_recording').notNull().default(false),
  },
  (t) => [
    check(
      'voice_sessions_outcome_check',
      sql`${t.outcome} in ('converted','abandoned','handoff','error')`,
    ),
    check('voice_sessions_locale_check', sql`${t.locale} in ('en','bn')`),
    index('idx_voice_sessions_branch_started').on(t.branchId, t.startedAt.desc()),
  ],
);

export const voiceTurns = pgTable(
  'voice_turns',
  {
    id: bigSerialPk(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => voiceSessions.id, { onDelete: 'cascade' }),
    turnIdx: integer('turn_idx').notNull(),
    role: text('role').notNull(),
    text: text('text').notNull(),
    intent: text('intent'),
    toolCalls: jsonb('tool_calls').$type<unknown[]>().notNull().default([]),
    toolCallCount: integer('tool_call_count').notNull().default(0),
    sttConfidence: numeric('stt_confidence', { precision: 4, scale: 3 }),
    firstAudioMs: integer('first_audio_ms'),
    latencyMs: jsonb('latency_ms').$type<Record<string, number>>().notNull().default({}),
    errorCode: text('error_code'),
    occurredAt: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_voice_turns_session_turn').on(t.sessionId, t.turnIdx),
    check('voice_turns_role_check', sql`${t.role} in ('guest','agent')`),
  ],
);
