import { describe, expect, it } from 'vitest';
import type { PrismaClient } from '@rms/db';
import { claimWebhookEvent, markWebhookEvent } from './webhook-inbox.js';

type InboxClient = Pick<PrismaClient, 'webhookEvent'>;

interface Row {
  status: string;
  attempts: number;
  processedAt: Date | null;
  lastError: string | null;
}

function fakeInbox() {
  const rows = new Map<string, Row>();
  const key = (provider: string, eventId: string) => `${provider}:${eventId}`;

  const delegate = {
    create: async ({
      data,
    }: {
      data: { provider: string; eventId: string; status: string; attempts: number };
    }) => {
      const id = key(data.provider, data.eventId);
      if (rows.has(id)) throw Object.assign(new Error('duplicate'), { code: 'P2002' });
      rows.set(id, {
        status: data.status,
        attempts: data.attempts,
        processedAt: null,
        lastError: null,
      });
      return data;
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: { provider: string; eventId: string; status: string };
      data: { status: string; attempts: { increment: number }; lastError: null };
    }) => {
      const row = rows.get(key(where.provider, where.eventId));
      if (!row || row.status !== where.status) return { count: 0 };
      row.status = data.status;
      row.attempts += data.attempts.increment;
      row.lastError = data.lastError;
      return { count: 1 };
    },
    update: async ({
      where,
      data,
    }: {
      where: { provider_eventId: { provider: string; eventId: string } };
      data: { status: string; processedAt: Date | null; lastError: string | null };
    }) => {
      const row = rows.get(key(where.provider_eventId.provider, where.provider_eventId.eventId));
      if (!row) throw new Error('missing webhook row');
      Object.assign(row, data);
      return row;
    },
  };

  return { client: { webhookEvent: delegate } as unknown as InboxClient, rows };
}

describe('webhook inbox (ADR-007)', () => {
  it('claims a new event, then makes the retry a duplicate', async () => {
    const { client, rows } = fakeInbox();

    await expect(claimWebhookEvent(client, 'stripe', 'evt_1', {})).resolves.toBe('claimed');
    await markWebhookEvent(client, 'stripe', 'evt_1', 'processed');

    expect(rows.get('stripe:evt_1')).toMatchObject({ status: 'processed', attempts: 1 });
    await expect(claimWebhookEvent(client, 'stripe', 'evt_1', {})).resolves.toBe('processed');
  });

  it('lets a retry re-claim an event whose settlement failed', async () => {
    const { client, rows } = fakeInbox();

    await claimWebhookEvent(client, 'razorpay', 'evt_2', {});
    await markWebhookEvent(client, 'razorpay', 'evt_2', 'failed', 'db timeout');

    expect(rows.get('razorpay:evt_2')).toMatchObject({
      status: 'failed',
      lastError: 'db timeout',
    });

    await expect(claimWebhookEvent(client, 'razorpay', 'evt_2', {})).resolves.toBe('claimed');
    expect(rows.get('razorpay:evt_2')).toMatchObject({
      status: 'pending',
      attempts: 2,
      lastError: null,
    });
  });
});
