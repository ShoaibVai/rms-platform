import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OutboxRelayService } from './outbox-relay.service.js';
import { OutboxService } from './outbox.service.js';
import { RealtimeDispatcher } from './realtime.dispatcher.js';
import { RealtimeRegistry } from './realtime.registry.js';
import { ReplayService } from './replay.service.js';
import { SocketEmitterService } from './socket-emitter.service.js';

/**
 * events/ owns the outbox writer, the relay, the stream consumer and the
 * realtime registry (AGENTS §5A). No other module may emit sockets or write
 * `outbox_events`. Socket.IO namespaces are attached by `hono/realtime.ts`.
 */
@Module({
  imports: [AuthModule],
  providers: [
    OutboxService,
    RealtimeRegistry,
    ReplayService,
    RealtimeDispatcher,
    OutboxRelayService,
    SocketEmitterService,
  ],
  exports: [OutboxService],
})
export class EventsModule {}
