import { describe, expect, it } from 'vitest';
import type { DatabaseClient } from '@rms/db/drizzle';
import { claimWebhookEvent, markWebhookEvent } from './webhook-inbox.js';

interface Row {
  status: string;
  attempts: number;
  processedAt: Date | null;
  lastError: string | null;
}

interface Patch {
  status: string;
  attempts?: unknown;
  processedAt?: Date | null;
  lastError?: string | null;
}

/** Drizzle binds predicate values as `Param` chunks; read them in order. */
function boundParams(condition: unknown): unknown[] {
  const chunks = (condition as { queryChunks?: unknown[] } | null)?.queryChunks;
  if (!Array.isArray(chunks)) return [];
  const values: unknown[] = [];
  for (const chunk of chunks) {
    if (chunk && typeof chunk === 'object' && 'encoder' in chunk && 'value' in chunk) {
      values.push((chunk as { value: unknown }).value);
    } else if (chunk && typeof chunk === 'object' && 'queryChunks' in chunk) {
      values.push(...boundParams(chunk));
    }
  }
  return values;
}

/**
 * In-memory stand-in for the two Drizzle statements the inbox issues:
 * `insert(...).values(...).onConflictDoNothing().returning(...)` and
 * `update(...).set(...).where(...)`.
 */
function fakeInbox() {
  const rows = new Map<string, Row>();
  const key = (provider: string, eventId: string) => `${provider}:${eventId}`;

  const apply = (patch: Patch) => (condition: unknown) => {
    const run = async (): Promise<Array<{ provider: string }>> => {
      const [provider, eventId, requiredStatus] = boundParams(condition) as [
        string,
        string,
        string?,
      ];
      const row = rows.get(key(provider, eventId));
      if (!row) return [];
      if (requiredStatus !== undefined && row.status !== requiredStatus) return [];
      row.status = patch.status;
      if (patch.attempts !== undefined) row.attempts += 1;
      if (patch.processedAt !== undefined) row.processedAt = patch.processedAt;
      if (patch.lastError !== undefined) row.lastError = patch.lastError;
      return [{ provider }];
    };
    return {
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        run().then(resolve, reject),
      returning: run,
    };
  };

  const db = {
    insert: () => ({
      values: (value: { provider: string; eventId: string; status: string; attempts: number }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const id = key(value.provider, value.eventId);
            if (rows.has(id)) return [];
            rows.set(id, {
              status: value.status,
              attempts: value.attempts,
              processedAt: null,
              lastError: null,
            });
            return [{ provider: value.provider }];
          },
        }),
      }),
    }),
    update: () => ({
      set: (patch: Patch) => ({ where: apply(patch) }),
    }),
  } as unknown as DatabaseClient;

  return { db, rows };
}

describe('webhook inbox (ADR-007)', () => {
  it('claims a new event, then makes the retry a duplicate', async () => {
    const { db, rows } = fakeInbox();

    await expect(claimWebhookEvent(db, 'stripe', 'evt_1', {})).resolves.toBe('claimed');
    await markWebhookEvent(db, 'stripe', 'evt_1', 'processed');

    expect(rows.get('stripe:evt_1')).toMatchObject({ status: 'processed', attempts: 1 });
    await expect(claimWebhookEvent(db, 'stripe', 'evt_1', {})).resolves.toBe('processed');
  });

  it('lets a retry re-claim an event whose settlement failed', async () => {
    const { db, rows } = fakeInbox();

    await claimWebhookEvent(db, 'razorpay', 'evt_2', {});
    await markWebhookEvent(db, 'razorpay', 'evt_2', 'failed', 'db timeout');

    expect(rows.get('razorpay:evt_2')).toMatchObject({
      status: 'failed',
      lastError: 'db timeout',
    });

    await expect(claimWebhookEvent(db, 'razorpay', 'evt_2', {})).resolves.toBe('claimed');
    expect(rows.get('razorpay:evt_2')).toMatchObject({
      status: 'pending',
      attempts: 2,
      lastError: null,
    });
  });
});
