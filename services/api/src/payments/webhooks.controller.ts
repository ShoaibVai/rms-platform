import { Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { badRequest } from '../platform/problems.js';
import { PaymentsService } from './payments.service.js';

function rawBodyOf(request: RawBodyRequest<Request>): Buffer {
  if (!request.rawBody) throw badRequest('Raw body is required for signature verification');
  return request.rawBody;
}

function headerOf(request: Request, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Provider callbacks (docs/contracts/01-rest-api.md §5). Never proxied publicly. */
@Controller('webhooks/payments')
export class PaymentWebhooksController {
  constructor(private readonly payments: PaymentsService) {}

  @Public()
  @Post('stripe')
  @HttpCode(200)
  async stripe(@Req() request: RawBodyRequest<Request>): Promise<unknown> {
    return this.payments.handleStripe(rawBodyOf(request), headerOf(request, 'stripe-signature'));
  }

  @Public()
  @Post('razorpay')
  @HttpCode(200)
  async razorpay(@Req() request: RawBodyRequest<Request>): Promise<unknown> {
    return this.payments.handleRazorpay(
      rawBodyOf(request),
      headerOf(request, 'x-razorpay-signature'),
    );
  }
}
