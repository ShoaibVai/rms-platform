import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { OrderingModule } from '../ordering/ordering.module.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [EventsModule, OrderingModule, AuditModule],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
