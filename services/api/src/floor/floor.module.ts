import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { AdminFloorController, FloorController } from './floor.controller.js';
import { FloorService } from './floor.service.js';

@Module({
  imports: [AuditModule, EventsModule],
  controllers: [FloorController, AdminFloorController],
  providers: [FloorService],
  exports: [FloorService],
})
export class FloorModule {}
