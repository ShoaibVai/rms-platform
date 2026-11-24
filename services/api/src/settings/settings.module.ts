import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { GuestSettingsController, SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';

@Module({
  imports: [AuditModule],
  controllers: [SettingsController, GuestSettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
