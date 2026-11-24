import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { MenuService } from '../menu/menu.service.js';
import { PlatformModule } from '../platform/platform.module.js';
import { QrService } from '../qr/qr.service.js';

/**
 * Minimal Nest context used while the HTTP layer moves to Hono.
 *
 * It deliberately excludes EventsModule: its socket emitter and relay are
 * long-running consumers and must not be started by the Hono process until the
 * realtime layer is ported.
 */
@Module({
  imports: [PlatformModule, AuthModule],
  providers: [AuditService, OutboxService, QrService, MenuService],
  exports: [AuditService, OutboxService, QrService, MenuService],
})
export class HonoCoreModule {}
