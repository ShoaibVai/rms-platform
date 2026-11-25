import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EventsModule } from '../events/events.module.js';
import { MenuService } from './menu.service.js';

@Module({
  imports: [AuditModule, EventsModule],
  providers: [MenuService],
  exports: [MenuService],
})
export class MenuModule {}
