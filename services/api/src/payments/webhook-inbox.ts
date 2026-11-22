import type { PrismaClient } from '@rms/db';
import type { Prisma } from '@rms/db';

/**
 * ADR-007 webhook inbox.
 *
 * The provider event is claimed before settlement and marked `processed` after
 * it. A failed settlement leaves the row `failed`, so the provider's retry can
 * claim it again; a `processed` row makes retries idempotent. This replaces the
 * old insert-and-forget marker, which turned a crashed handler into a permanent
 * duplicate and lost `payment.captured`.
 */
type InboxClient = Pick<PrismaClient, 'webhookEvent'>;

export async function claimWebhookEvent(
  prisma: InboxClient,
  provider: string,
  eventId: string,
  payload: unknown,
): Promise<'claimed' | 'processed'> {
  try {
    await prisma.webhookEvent.create({
      data: {
        provider,
        eventId,
        payload: payload as Prisma.InputJsonValue,
        status: 'pending',
        attempts: 1,
      },
    });
    return 'claimed';
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'P2002') throw error;

    // Already seen: re-claim only if a previous attempt failed.
    const retried = await prisma.webhookEvent.updateMany({
      where: { provider, eventId, status: 'failed' },
      data: { status: 'pending', attempts: { increment: 1 }, lastError: null },
    });
    return retried.count === 1 ? 'claimed' : 'processed';
  }
}

export async function markWebhookEvent(
  prisma: InboxClient,
  provider: string,
  eventId: string,
  status: 'processed' | 'failed',
  lastError?: string,
): Promise<void> {
  await prisma.webhookEvent.update({
    where: { provider_eventId: { provider, eventId } },
    data: {
      status,
      processedAt: status === 'processed' ? new Date() : null,
      lastError: lastError ?? null,
    },
  });
}

export function webhookErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 1000);
}
