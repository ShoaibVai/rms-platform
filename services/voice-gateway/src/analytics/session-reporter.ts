import type { Logger } from 'pino';
import type {
  VoiceFunnelEventRequest,
  VoiceSessionEndRequest,
  VoiceSessionBootstrapResponse,
  VoiceToolCallRecord,
} from '@rms/shared-types';
import type { InternalClient } from '../internal/client.js';

/**
 * Durable session capture without DB access: every turn/event/end goes through
 * `/i/voice/*`. Analytics failures are logged but never break the conversation.
 */
export class SessionReporter {
  constructor(
    private readonly client: InternalClient,
    private readonly session: VoiceSessionBootstrapResponse,
    private readonly logger: Logger,
  ) {}

  async turn(input: {
    role: 'guest' | 'agent';
    text: string;
    intent?: string | null;
    toolCalls?: unknown[];
    sttConfidence?: number | null;
    latencyMs?: Record<string, number>;
  }): Promise<void> {
    await this.client
      .appendTurn(this.session.session_id, {
        role: input.role,
        text: input.text,
        intent: input.intent ?? null,
        tool_calls: (input.toolCalls ?? []) as VoiceToolCallRecord[],
        stt_confidence: input.sttConfidence ?? null,
        latency_ms: input.latencyMs ?? {},
      })
      .catch((error: unknown) => {
        this.logger.warn(
          { err: error, sessionId: this.session.session_id },
          'voice turn write failed',
        );
      });
  }

  async event(event: VoiceFunnelEventRequest): Promise<void> {
    await this.client.reportEvent(this.session.session_id, event).catch((error: unknown) => {
      this.logger.warn(
        { err: error, sessionId: this.session.session_id, type: event.type },
        'voice funnel event write failed',
      );
    });
  }

  async end(body: VoiceSessionEndRequest): Promise<void> {
    await this.client.endSession(this.session.session_id, body).catch((error: unknown) => {
      this.logger.warn(
        { err: error, sessionId: this.session.session_id },
        'voice session end failed',
      );
    });
  }
}
