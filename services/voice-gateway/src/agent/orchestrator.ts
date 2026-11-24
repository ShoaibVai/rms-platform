import type { Logger } from 'pino';
import type {
  VoiceFsmState,
  VoiceServerFrame,
  VoiceSessionBootstrapResponse,
  VoiceToolCallRecord,
} from '@rms/shared-types';
import {
  VOICE_MAX_TOOL_CALLS_PER_TURN,
  VOICE_TURN_TIMEOUT_MS,
  voiceToolNameSchema,
} from '@rms/shared-types';
import type { AdapterSet, LlmMessage } from '../adapters/types.js';
import type { SessionReporter } from '../analytics/session-reporter.js';
import type { VoiceFsm } from '../fsm/session-fsm.js';
import type { Metrics } from '../core/metrics.js';
import type { InternalClient } from '../internal/client.js';
import { compileMenuContext, type CompiledMenuContext } from './menu-context.js';
import { VOICE_TOOLS, VoiceToolRouter } from './tools.js';

export interface OrchestratorDeps {
  client: InternalClient;
  fsm: VoiceFsm;
  adapters: AdapterSet;
  session: VoiceSessionBootstrapResponse;
  branchName: string;
  menu: CompiledMenuContext;
  reporter: SessionReporter;
  send: (frame: VoiceServerFrame) => void;
  logger: Logger;
  metrics: Metrics;
}

/**
 * Turn orchestrator (docs/architecture/04 §3). The LLM only chooses tools; the
 * server owns the cart, IDs, prices and the 4-call/12-second guardrails.
 */
export class VoiceOrchestrator {
  private history: LlmMessage[] = [];
  private toolRouter: VoiceToolRouter;
  private busy = false;
  private abort: AbortController | null = null;
  private orderPlaced = false;
  private handedOff = false;
  private checkoutIntentReported = false;
  private confidenceSum = 0;
  private confidenceCount = 0;
  private totalLatencyMs = 0;
  private currentMenu: CompiledMenuContext;

  constructor(private readonly deps: OrchestratorDeps) {
    this.currentMenu = deps.menu;
    this.toolRouter = new VoiceToolRouter(deps.client, deps.session.guest_session_id, {
      onCart: async (cart) => {
        this.deps.send({ type: 'cart.delta', cart });
        const first = cart.items[0];
        if (first && (await this.deps.fsm.claimCartFirstItem())) {
          await this.deps.reporter.event({
            type: 'voice.cart_first_item',
            menu_item_id: first.menu_item_id,
          });
        }
      },
      onOrder: async (order) => {
        this.orderPlaced = true;
        this.deps.send({
          type: 'order.created',
          order: { id: order.id, order_no: order.order_no, total: order.total },
        });
        this.deps.logger.info({ orderId: order.id, orderNo: order.order_no }, 'voice order placed');
      },
      onHandoff: async (reason) => {
        if (this.handedOff) return;
        this.handedOff = true;
        await this.deps.fsm.transition('handoff').catch(() => undefined);
        this.deps.send({ type: 'handoff', reason });
        await this.deps.reporter.event({ type: 'voice.handoff', reason });
      },
      onCheckoutIntent: async (cartTotal) => {
        if (this.checkoutIntentReported) return;
        this.checkoutIntentReported = true;
        await this.deps.reporter.event({
          type: 'voice.checkout_intended',
          cart_total: cartTotal,
        });
      },
    });
  }

  updateMenu(menu: CompiledMenuContext): void {
    this.currentMenu = menu;
  }

  get sttConfidenceAverage(): number | null {
    return this.confidenceCount === 0 ? null : this.confidenceSum / this.confidenceCount;
  }

  get outcome(): 'converted' | 'abandoned' | 'handoff' | 'error' {
    if (this.handedOff) return 'handoff';
    if (this.orderPlaced) return 'converted';
    return 'abandoned';
  }

  async playGreeting(greeting: string): Promise<void> {
    const state = await this.deps.fsm.snapshot();
    if (state.state !== 'idle') return;
    try {
      await this.deps.fsm.transition('speaking');
      this.sendState('speaking');
      await this.speak(greeting);
      await this.deps.fsm.transition('listening');
      this.sendState('listening');
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'greeting playback failed');
      await this.deps.fsm.transition('listening').catch(() => undefined);
    }
  }

  async runTurn(userText: string, sttConfidence: number | null): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const started = performance.now();
    this.abort = new AbortController();
    const timer = setTimeout(() => this.abort?.abort(), VOICE_TURN_TIMEOUT_MS);

    if (sttConfidence !== null) {
      this.confidenceSum += sttConfidence;
      this.confidenceCount += 1;
    }

    const toolCalls: VoiceToolCallRecord[] = [];
    let firstAudioAt: number | null = null;

    try {
      const snapshot = await this.deps.fsm.snapshot();
      if (snapshot.state === 'handoff' || snapshot.state === 'closed') return;
      if (snapshot.state !== 'listening') {
        await this.deps.fsm.transition('listening').catch(() => undefined);
        this.sendState('listening');
      }
      await this.deps.fsm.transition('transcribing');
      await this.deps.fsm.transition('thinking');
      this.sendState('thinking');

      const messages: LlmMessage[] = [
        {
          role: 'system',
          content: compileMenuContext(this.currentMenu.items, {
            locale: this.deps.session.locale,
            persona: this.deps.session.persona,
            branchName: this.deps.branchName,
          }).prompt,
        },
        ...this.history.slice(-8),
        { role: 'user', content: userText },
      ];

      let finalText = '';
      let callCount = 0;
      for (let round = 0; round < 2; round += 1) {
        const result = await this.deps.adapters.llm.complete({
          messages,
          tools: VOICE_TOOLS,
          signal: this.abort.signal,
        });
        if (result.toolCalls.length === 0) {
          finalText = result.text.trim();
          break;
        }

        messages.push({
          role: 'assistant',
          content: result.text,
          toolCalls: result.toolCalls,
        });

        for (const call of result.toolCalls) {
          if (callCount >= VOICE_MAX_TOOL_CALLS_PER_TURN) break;
          callCount += 1;
          const name = voiceToolNameSchema.safeParse(call.name);
          const outcome = name.success
            ? await this.toolRouter.execute(name.data, call.arguments)
            : { ok: false, result: { error: `unknown_tool:${call.name}` } };
          toolCalls.push({
            name: name.success ? name.data : 'get_cart',
            arguments:
              typeof call.arguments === 'object' && call.arguments !== null
                ? (call.arguments as Record<string, unknown>)
                : {},
            ...(outcome.ok
              ? { result: outcome.result }
              : { error: JSON.stringify(outcome.result) }),
          });
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            content: JSON.stringify(outcome.result).slice(0, 4_000),
          });
        }
        if (callCount >= VOICE_MAX_TOOL_CALLS_PER_TURN) break;
      }

      if (!finalText) {
        const lastTool = toolCalls[toolCalls.length - 1];
        finalText = lastTool?.error
          ? 'Sorry, I could not do that. Could you say it another way?'
          : 'Okay, done. Anything else?';
      }

      await this.deps.fsm.transition('speaking');
      this.sendState('speaking');
      const audioStart = performance.now();
      firstAudioAt = audioStart;
      await this.speak(finalText);

      await this.deps.fsm.transition('listening');
      this.sendState('listening');

      this.history.push({ role: 'user', content: userText });
      this.history.push({ role: 'assistant', content: finalText });

      const elapsed = performance.now() - started;
      this.totalLatencyMs += Math.round(elapsed);
      await this.deps.reporter.turn({
        role: 'guest',
        text: userText,
        sttConfidence,
        latencyMs: { stt: 0, total: Math.round(elapsed) },
      });
      await this.deps.reporter.turn({
        role: 'agent',
        text: finalText,
        intent: toolCalls[0]?.name ?? null,
        toolCalls,
        latencyMs: {
          llm: Math.round(audioStart - started),
          tts: Math.round(performance.now() - audioStart),
          total: Math.round(elapsed),
        },
      });

      await this.deps.fsm.bumpTurn();
      await this.deps.fsm.resetFailures();
      this.deps.metrics.inc('rms_voice_turns_total', { outcome: 'ok' });
      this.deps.metrics.observe('rms_voice_turn_latency_seconds', elapsed / 1_000);
      if (firstAudioAt !== null) {
        this.deps.metrics.observe(
          'rms_voice_first_audio_seconds',
          (firstAudioAt - started) / 1_000,
        );
      }
    } catch (error) {
      // Barge-in aborts the in-flight turn deliberately; it is not a failure.
      if (this.abort?.signal.aborted) {
        await this.deps.fsm.transition('listening').catch(() => undefined);
        this.sendState('listening');
        return;
      }

      const failure = await this.deps.fsm.recordFailure();
      this.deps.metrics.inc('rms_voice_turns_total', { outcome: 'error' });
      this.deps.metrics.inc('rms_voice_failures_total');
      this.deps.logger.warn(
        { err: error, failures: failure.failures, sessionId: this.deps.session.session_id },
        'voice turn failed',
      );
      this.deps.send({
        type: 'error',
        code: 'turn_failed',
        message: 'Sorry, I did not catch that. Please try again.',
        retryable: true,
      });
      if (failure.handoff) {
        this.handedOff = true;
        this.deps.send({ type: 'handoff', reason: 'three consecutive failures' });
        await this.deps.reporter.event({
          type: 'voice.handoff',
          reason: 'three consecutive failures',
        });
      } else {
        await this.deps.fsm.transition('error').catch(() => undefined);
        await this.deps.fsm.transition('listening').catch(() => undefined);
        this.sendState('listening');
      }
    } finally {
      clearTimeout(timer);
      this.busy = false;
    }
  }

  /** UI-13: the visual allergy chips write straight to the server-side cart. */
  async setAllergens(allergens: string[]): Promise<void> {
    await this.toolRouter.execute('set_allergy_filter', { allergens });
  }

  /** SCR-02 checkout button; deterministic, no LLM turn. */
  async checkout(): Promise<void> {
    if (this.orderPlaced) return;
    const outcome = await this.toolRouter.execute('checkout', {});
    if (!outcome.ok) {
      const result = outcome.result as { error?: unknown };
      this.deps.send({
        type: 'error',
        code: 'checkout_failed',
        message: typeof result.error === 'string' ? result.error : 'Could not place the order yet.',
        retryable: true,
      });
    }
  }

  bargeIn(): void {
    if (!this.abort) return;
    this.abort.abort();
    this.deps.send({ type: 'tts.audio', seq: 0, audio_base64: '', final: true });
    void this.deps.fsm
      .snapshot()
      .then((snapshot) =>
        snapshot.state === 'speaking' ? this.deps.fsm.transition('listening') : snapshot.state,
      )
      .then((state) => this.sendState(state))
      .catch(() => undefined);
  }

  async close(): Promise<void> {
    this.abort?.abort();
    const snapshot = await this.deps.fsm.snapshot().catch(() => null);
    await this.deps.reporter.end({
      outcome: this.outcome,
      turn_count: snapshot?.turns ?? 0,
      stt_confidence_avg: this.sttConfidenceAverage,
      total_latency_ms: this.totalLatencyMs,
    });
    await this.deps.adapters.stt.close().catch(() => undefined);
    await this.deps.adapters.tts.close().catch(() => undefined);
    await this.deps.fsm.close().catch(() => undefined);
  }

  private async speak(text: string): Promise<void> {
    let seq = 0;
    const signal = this.abort?.signal;
    for await (const chunk of this.deps.adapters.tts.synthesize(text, {
      locale: this.deps.session.locale,
      ...(signal ? { signal } : {}),
    })) {
      if (signal?.aborted) break;
      this.deps.send({
        type: 'tts.audio',
        seq,
        audio_base64: chunk.toString('base64'),
        final: false,
      });
      seq += 1;
    }
    this.deps.send({ type: 'tts.audio', seq, audio_base64: '', final: true });
  }

  private sendState(state: VoiceFsmState): void {
    this.deps.send({ type: 'agent.state', state });
  }
}
