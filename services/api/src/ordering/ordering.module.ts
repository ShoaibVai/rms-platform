import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { FloorModule } from '../floor/floor.module.js';
import { MenuModule } from '../menu/menu.module.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { OrderingService } from './ordering.service.js';

@Module({
  imports: [MenuModule, FloorModule, TenancyModule, EventsModule, AuditModule],
  providers: [OrderingService],
  exports: [OrderingService],
})
export class OrderingModule {}
