import { describe, expect, it } from 'vitest';
import {
  EVENT_TYPES,
  eventEnvelopeSchema,
  eventPayloadSchemas,
  eventTypeSchema,
} from '../../packages/shared-types/src/index.js';
import { EVENT_SAMPLES, SAMPLE_ENVELOPE } from './fixtures/event-samples.js';

describe('event catalog contract', () => {
  it('declares exactly the 31 catalog events, unique', () => {
    expect(EVENT_TYPES).toHaveLength(31);
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length);
  });

  it('has a payload schema for every declared event type', () => {
    for (const type of EVENT_TYPES) {
      expect(eventPayloadSchemas[type], `missing schema for ${type}`).toBeDefined();
    }
    expect(Object.keys(eventPayloadSchemas).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it('accepts the documented sample payload for every event', () => {
    const failures: string[] = [];

    for (const type of EVENT_TYPES) {
      const sample = EVENT_SAMPLES[type];
      expect(sample, `missing fixture for ${type}`).toBeDefined();

      const result = eventPayloadSchemas[type].safeParse(sample);
      if (!result.success) {
        failures.push(`${type}: ${result.error.issues.map((i) => i.message).join(', ')}`);
      }
    }

    expect(failures).toEqual([]);
  });

  it('covers every fixture with a known event type', () => {
    expect(Object.keys(EVENT_SAMPLES).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it('parses the delivery envelope and rejects unknown event types', () => {
    expect(eventEnvelopeSchema.safeParse(SAMPLE_ENVELOPE).success).toBe(true);
    expect(
      eventEnvelopeSchema.safeParse({ ...SAMPLE_ENVELOPE, type: 'order.exploded' }).success,
    ).toBe(false);
    expect(eventTypeSchema.safeParse('order.exploded').success).toBe(false);
  });

  it('keeps money as decimal strings, never numbers', () => {
    const sample = EVENT_SAMPLES['payment.captured'] as { amount: unknown };
    const bad = { ...(EVENT_SAMPLES['payment.captured'] as object), amount: 1120 };
    expect(eventPayloadSchemas['payment.captured'].safeParse(sample).success).toBe(true);
    expect(eventPayloadSchemas['payment.captured'].safeParse(bad).success).toBe(false);
  });
});
