import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

export type NotificationChannel = 'email' | 'whatsapp';

export interface NotificationMessage {
  id: string;
  channel: NotificationChannel;
  to: string;
  subject: string;
  body: string;
  template: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface NotificationTransport {
  send(message: NotificationMessage): Promise<void>;
}

export class NoopNotificationTransport implements NotificationTransport {
  async send(): Promise<void> {
    // Deliberately does nothing; the message is only logged by the consumer.
  }
}

/** HTTP bridge for an email/WhatsApp gateway; no provider SDK in the worker. */
export class HttpNotificationTransport implements NotificationTransport {
  constructor(
    private readonly endpoints: {
      email?: string | undefined;
      whatsapp?: string | undefined;
      whatsappToken?: string | undefined;
    },
  ) {}

  async send(message: NotificationMessage): Promise<void> {
    const url = message.channel === 'email' ? this.endpoints.email : this.endpoints.whatsapp;
    if (!url) throw new Error(`no transport configured for ${message.channel}`);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(message.channel === 'whatsapp' && this.endpoints.whatsappToken
          ? { authorization: `Bearer ${this.endpoints.whatsappToken}` }
          : {}),
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`${message.channel} transport returned ${response.status}`);
    }
  }
}

/**
 * Durable notification outbox. Every message is written to a Redis list first,
 * then delivered; successful deliveries are removed. This is the "no silent
 * drops" rule applied to messaging when SMTP/WhatsApp is temporarily down.
 */
export class NotificationDispatcher {
  constructor(
    private readonly redis: Redis,
    private readonly transport: NotificationTransport,
    private readonly logger: Logger,
    private readonly listKey: string,
    private readonly options: { persist: boolean; deliver: boolean },
  ) {}

  async enqueue(message: NotificationMessage): Promise<void> {
    if (this.options.persist) {
      const existing = await this.redis.lpos(this.listKey, JSON.stringify(message));
      if (existing !== null) {
        this.logger.debug({ notificationId: message.id }, 'notification already queued');
      } else {
        await this.redis.lpush(this.listKey, JSON.stringify(message));
      }
    }

    if (!this.options.deliver) return;
    // On failure the message stays in the list; the consumer retries on redelivery.
    await this.transport.send(message);
    if (this.options.persist) {
      await this.redis.lrem(this.listKey, 0, JSON.stringify(message));
    }
    this.logger.info(
      { notificationId: message.id, channel: message.channel },
      'notification delivered',
    );
  }
}
