/**
 * Provider webhooks — docs/contracts/01-rest-api.md §5.
 * Signature verification and idempotency (webhook_events) are runtime concerns;
 * these schemas describe the minimum fields the handlers rely on. No PANs ever.
 */
import { z } from 'zod';

export const webhookAckSchema = z.object({
  received: z.literal(true),
  duplicate: z.boolean(),
});
export type WebhookAck = z.infer<typeof webhookAckSchema>;

export const stripeWebhookEventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.object({
    object: z.record(z.unknown()),
  }),
});
export type StripeWebhookEvent = z.infer<typeof stripeWebhookEventSchema>;

export const razorpayWebhookEventSchema = z.object({
  event: z.string().min(1),
  payload: z.record(z.unknown()),
});
export type RazorpayWebhookEvent = z.infer<typeof razorpayWebhookEventSchema>;

export const whatsappWebhookEventSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.record(z.unknown())),
});
export type WhatsappWebhookEvent = z.infer<typeof whatsappWebhookEventSchema>;
