import type { Logger } from 'pino';
import type { LanguageModel } from 'ai';
import {
  SentenceChunker,
  startAgentTurn,
  type AgentMenuSnapshot,
  type AgentToolPort,
} from '@rms/ai';
import type {
  Cart,
  CartCheckoutResponse,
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
import type { AdapterSet } from '../adapters/types.js';
import type { SessionReporter } from '../analytics/session-reporter.js';
import type { VoiceFsm } from '../fsm/session-fsm.js';
import type { Metrics } from '../core/metrics.js';

export interface OrchestratorDeps {
  port: AgentToolPort;
  fsm: VoiceFsm;
  adapters: AdapterSet;
  session: VoiceSessionBootstrapResponse;
  snapshot: AgentMenuSnapshot;
  model: LanguageModel;
  reporter: SessionReporter;
  send: (frame: VoiceServerFrame) => void;
  logger: Logger;
  metrics: Metrics;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCart(value: unknown): value is Cart {
  return isRecord(value) && Array.isArray(value.items) && isRecord(value.totals);
}

function isCheckout(value: unknown): value is CartCheckoutResponse {
  return isRecord(value) && isRecord(value.order) && typeof value.order.id === 'string';
}

/**
 * Turn orchestrator. The AI SDK chooses tools; the server owns the cart, IDs,
 * prices and the 4-step/12-second guardrails (ADR-012).
 */
export class VoiceOrchestrator {
  private history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  private busy = false;
  private abort: AbortController | null = null;
  private orderPlaced = false;
  private handedOff = false;
  private checkoutIntentReported = false;
  private confidenceSum = 0;
  private confidenceCount = 0;
  private totalLatencyMs = 0;
  private snapshot: AgentMenuSnapshot;

  constructor(private readonly deps: OrchestratorDeps) {
    this.snapshot = deps.snapshot;
  }

  updateSnapshot(snapshot: AgentMenuSnapshot): void {
    this.snapshot = snapshot;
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
    let finalText = '';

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

      const { result } = startAgentTurn({
        model: this.deps.model,
        snapshot: this.snapshot,
        messages: [...this.history, { role: 'user', content: userText }],
        port: this.deps.port,
        abortSignal: this.abort.signal,
        onStepEnd: (step) => {
          this.deps.metrics.observe('rms_agent_step_seconds', step.performance.stepTimeMs / 1_000);
        },
      });

      const chunker = new SentenceChunker();
      const byCallId = new Map<string, VoiceToolCallRecord>();

      for await (const part of result.stream) {
        if (part.type === 'text-delta') {
          finalText += part.text;
          for (const sentence of chunker.push(part.text)) {
            if (firstAudioAt === null) {
              await this.deps.fsm.transition('speaking');
              this.sendState('speaking');
              firstAudioAt = performance.now();
            }
            await this.speak(sentence);
          }
          continue;
        }
        if (part.type === 'tool-call') {
          this.sendState('toolcall');
          const name = voiceToolNameSchema.safeParse(part.toolName);
          if (!name.success) continue;
          const record: VoiceToolCallRecord = {
            name: name.data,
            arguments: isRecord(part.input) ? part.input : {},
          };
          byCallId.set(part.toolCallId, record);
          if (toolCalls.length < VOICE_MAX_TOOL_CALLS_PER_TURN) toolCalls.push(record);
          continue;
        }
        if (part.type === 'tool-result') {
          const record = byCallId.get(part.toolCallId);
          if (record) record.result = part.output;
          await this.applyToolResult(part.toolName, part.output);
          continue;
        }
        if (part.type === 'tool-error') {
          const record = byCallId.get(part.toolCallId);
          if (record) record.error = String(part.error);
          this.deps.metrics.inc('rms_voice_tool_errors_total', { tool: part.toolName });
          continue;
        }
        if (part.type === 'error') {
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        }
      }

      for (const sentence of chunker.flush()) {
        if (firstAudioAt === null) {
          await this.deps.fsm.transition('speaking');
          this.sendState('speaking');
          firstAudioAt = performance.now();
        }
        await this.speak(sentence);
      }

      if (!finalText.trim()) finalText = this.orderPlaced ? 'Order placed.' : 'Okay.';
      if (!this.handedOff) {
        await this.deps.fsm.transition('listening');
        this.sendState('listening');
      }

      this.history.push({ role: 'user', content: userText });
      this.history.push({ role: 'assistant', content: finalText });
      this.history = this.history.slice(-8);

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
          llm: Math.round(firstAudioAt ? firstAudioAt - started : elapsed),
          tts: Math.round(firstAudioAt ? elapsed - (firstAudioAt - started) : 0),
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

  private async applyToolResult(toolName: string, output: unknown): Promise<void> {
    if (isCart(output)) {
      this.deps.send({ type: 'cart.delta', cart: output });
      const first = output.items[0];
      if (first && (await this.deps.fsm.claimCartFirstItem())) {
        await this.deps.reporter.event({
          type: 'voice.cart_first_item',
          menu_item_id: first.menu_item_id,
        });
      }
      return;
    }
    if (isCheckout(output)) {
      this.orderPlaced = true;
      if (!this.checkoutIntentReported) {
        this.checkoutIntentReported = true;
        await this.deps.reporter.event({
          type: 'voice.checkout_intended',
          cart_total: output.order.total,
        });
      }
      this.deps.send({
        type: 'order.created',
        order: {
          id: output.order.id,
          order_no: output.order.order_no,
          total: output.order.total,
        },
      });
      return;
    }
    if (toolName === 'browseOrHighlightMenu' && isRecord(output)) {
      const ids = Array.isArray(output.highlight_ids)
        ? output.highlight_ids.filter((id): id is string => typeof id === 'string')
        : [];
      if (ids.length > 0) this.deps.send({ type: 'menu.highlight', item_ids: ids, scroll: true });
      return;
    }
    if (toolName === 'escalateToHuman') {
      if (this.handedOff) return;
      this.handedOff = true;
      await this.deps.fsm.transition('handoff').catch(() => undefined);
      this.deps.send({ type: 'handoff', reason: 'guest requested a human' });
      await this.deps.reporter.event({ type: 'voice.handoff', reason: 'guest requested a human' });
      return;
    }
    if (toolName === 'submitOrderToKitchen') {
      if (!this.checkoutIntentReported) {
        this.checkoutIntentReported = true;
        await this.deps.reporter.event({ type: 'voice.checkout_intended', cart_total: '0.00' });
      }
    }
  }

  /** UI-13: the visual allergy chips write straight to the server-side cart. */
  async setAllergens(allergens: string[]): Promise<void> {
    const cart = await this.deps.port.setDietaryAllergies({ allergens });
    this.deps.send({ type: 'cart.delta', cart });
  }

  /** SCR-02 checkout button; deterministic, no LLM turn. */
  async checkout(): Promise<void> {
    if (this.orderPlaced) return;
    try {
      const order = await this.deps.port.submitOrder({ confirm: true });
      this.orderPlaced = true;
      this.deps.send({
        type: 'order.created',
        order: { id: order.order.id, order_no: order.order.order_no, total: order.order.total },
      });
    } catch (error) {
      this.deps.send({
        type: 'error',
        code: 'checkout_failed',
        message: error instanceof Error ? error.message : 'Could not place the order yet.',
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
