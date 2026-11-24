import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { StaffTimeclockController, StaffingController } from './staffing.controller.js';
import { StaffingService } from './staffing.service.js';

@Module({
  imports: [AuditModule],
  controllers: [StaffingController, StaffTimeclockController],
  providers: [StaffingService],
  exports: [StaffingService],
})
export class StaffingModule {}
