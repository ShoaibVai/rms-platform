import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { OrderingModule } from '../ordering/ordering.module.js';
import { KdsController } from './kds.controller.js';
import { KdsService } from './kds.service.js';

@Module({
  imports: [OrderingModule, AuditModule, EventsModule],
  controllers: [KdsController],
  providers: [KdsService],
})
export class KdsModule {}
