import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { ProcurementService } from './procurement.service.js';

@Module({
  imports: [AuditModule, EventsModule],
  providers: [ProcurementService],
  exports: [ProcurementService],
})
export class ProcurementModule {}
