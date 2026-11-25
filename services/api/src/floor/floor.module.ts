import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { FloorService } from './floor.service.js';

@Module({
  imports: [AuditModule, EventsModule],
  providers: [FloorService],
  exports: [FloorService],
})
export class FloorModule {}
