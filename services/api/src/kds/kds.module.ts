import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { OrderingModule } from '../ordering/ordering.module.js';
import { KdsService } from './kds.service.js';

@Module({
  imports: [OrderingModule, AuditModule, EventsModule],
  providers: [KdsService],
})
export class KdsModule {}
