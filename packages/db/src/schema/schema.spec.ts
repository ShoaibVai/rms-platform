import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from './index.js';

function columnNames(table: Parameters<typeof getTableConfig>[0]): string[] {
  return getTableConfig(table).columns.map((column) => column.name);
}

describe('Drizzle schema coverage', () => {
  it('keeps the spec-readiness tables', () => {
    expect(columnNames(schema.cartDrafts)).toContain('guest_session_id');
    expect(columnNames(schema.cartDrafts)).toContain('version');
    expect(columnNames(schema.cartItems)).toContain('status');
    expect(columnNames(schema.cartItemModifiers)).toContain('modifier_id');
    expect(columnNames(schema.printJobs)).toContain('printer_target');
  });

  it('keeps CUS-02 / CUS-08 / CUS-12 columns', () => {
    expect(columnNames(schema.branchMenuOverrides)).toEqual(
      expect.arrayContaining(['is_available', 'available_count', 'sold_out_at', 'reason']),
    );
    expect(columnNames(schema.modifiers)).toEqual(
      expect.arrayContaining(['allergens', 'dietary_tags', 'is_available']),
    );
    expect(columnNames(schema.orderItems)).toContain('allergen_snapshot');
    expect(columnNames(schema.orderItems)).toContain('allergy_callout');
  });

  it('keeps order numbering and replay keys', () => {
    const orderConfig = getTableConfig(schema.orders);
    expect(orderConfig.indexes.map((index) => index.config.name)).toContain(
      'idx_orders_business_day',
    );
    expect(columnNames(schema.orders)).toEqual(
      expect.arrayContaining(['branch_id', 'business_date', 'order_no', 'allergy_flags']),
    );
    expect(columnNames(schema.outboxEvents)).toEqual(
      expect.arrayContaining(['id', 'event_type', 'payload', 'published_at', 'traceparent']),
    );
  });

  it('keeps voice telemetry and persona snapshots', () => {
    expect(columnNames(schema.voiceSessions)).toEqual(
      expect.arrayContaining(['persona_name', 'llm_model', 'first_audio_ms', 'handoff_reason']),
    );
    expect(columnNames(schema.branches)).toEqual(
      expect.arrayContaining(['supported_locales', 'voice_config_version']),
    );
  });
});
