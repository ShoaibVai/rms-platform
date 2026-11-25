import { and, eq, sql, webhookEvents } from '@rms/db/drizzle';
import type { DatabaseClient } from '@rms/db/drizzle';

/**
 * ADR-007 webhook inbox.
 *
 * The provider event is claimed before settlement and marked `processed` after
 * it. A failed settlement leaves the row `failed`, so the provider's retry can
 * claim it again; a `processed` row makes retries idempotent. This replaces the
 * old insert-and-forget marker, which turned a crashed handler into a permanent
 * duplicate and lost `payment.captured`.
 *
 * `webhook_events` is keyed by `(provider, event_id)` and has no tenant scope, so
 * the inbox takes the plain Drizzle client rather than a tenant transaction.
 */
export async function claimWebhookEvent(
  db: DatabaseClient,
  provider: string,
  eventId: string,
  payload: unknown,
): Promise<'claimed' | 'processed'> {
  const inserted = await db
    .insert(webhookEvents)
    .values({ provider, eventId, payload, status: 'pending', attempts: 1 })
    .onConflictDoNothing()
    .returning({ provider: webhookEvents.provider });
  if (inserted.length === 1) return 'claimed';

  // Already seen: re-claim only if a previous attempt failed.
  const reclaimed = await db
    .update(webhookEvents)
    .set({ status: 'pending', attempts: sql`${webhookEvents.attempts} + 1`, lastError: null })
    .where(
      and(
        eq(webhookEvents.provider, provider),
        eq(webhookEvents.eventId, eventId),
        eq(webhookEvents.status, 'failed'),
      ),
    )
    .returning({ provider: webhookEvents.provider });
  return reclaimed.length === 1 ? 'claimed' : 'processed';
}

export async function markWebhookEvent(
  db: DatabaseClient,
  provider: string,
  eventId: string,
  status: 'processed' | 'failed',
  lastError?: string,
): Promise<void> {
  await db
    .update(webhookEvents)
    .set({
      status,
      processedAt: status === 'processed' ? new Date() : null,
      lastError: lastError ?? null,
    })
    .where(and(eq(webhookEvents.provider, provider), eq(webhookEvents.eventId, eventId)));
}

export function webhookErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 1000);
}
