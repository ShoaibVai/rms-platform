import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { OrderingModule } from '../ordering/ordering.module.js';
import {
  AdminPaymentsController,
  PaymentsController,
  StaffPaymentsController,
} from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PaymentWebhooksController } from './webhooks.controller.js';

@Module({
  imports: [EventsModule, OrderingModule, AuditModule],
  controllers: [
    PaymentsController,
    StaffPaymentsController,
    AdminPaymentsController,
    PaymentWebhooksController,
  ],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
