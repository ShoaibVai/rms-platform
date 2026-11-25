import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { EventsModule } from '../events/events.module.js';
import { MenuModule } from '../menu/menu.module.js';
import { VoiceService } from './voice.service.js';

/**
 * Voice bounded context: owns `voice_sessions` / `voice_turns` and the funnel
 * events. The gateway calls the internal surface; it never touches Postgres.
 */
@Module({
  imports: [AuthModule, EventsModule, MenuModule, AuditModule],
  providers: [VoiceService],
})
export class VoiceModule {}
