import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { InventoryService } from './inventory.service.js';

@Module({
  imports: [AuditModule, EventsModule],
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
