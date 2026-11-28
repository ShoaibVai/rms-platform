import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import {
  VOICE_SAMPLE_RATE_HZ,
  voiceClientFrameSchema,
  type CartUpdatedPayload,
  type VoiceMenuContextItem,
  type VoiceServerFrame,
  type VoiceSessionBootstrapResponse,
} from '@rms/shared-types';
import type { VoiceEnv } from '../config/env.js';
import type { Metrics } from '../core/metrics.js';
import { createAdapters } from '../adapters/factory.js';
import type { AdapterSet } from '../adapters/types.js';
import { VoiceFsm } from '../fsm/session-fsm.js';
import { InternalApiError, type InternalClient } from '../internal/client.js';
import { SessionReporter } from '../analytics/session-reporter.js';
import { createBranchModel, snapshotFromVoiceMenu } from '@rms/ai';
import { HttpAgentToolPort } from '../agent/http-port.js';
import { VoiceOrchestrator } from '../agent/orchestrator.js';

interface Runtime {
  ws: WebSocket;
  session: VoiceSessionBootstrapResponse;
  fsm: VoiceFsm;
  adapters: AdapterSet;
  orchestrator: VoiceOrchestrator;
  menuItems: VoiceMenuContextItem[];
  activeKey: string;
  sttStarted: boolean;
  lastPartial: string;
  turnFinalized: boolean;
  finalTimer: NodeJS.Timeout | null;
  /** Highest cart version pushed on this socket (ADR-013 §3). */
  lastCartVersion: number;
  closed: boolean;
}

function send(ws: WebSocket, frame: VoiceServerFrame): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
}

/**
 * One WebSocket per voice session (docs/architecture/04 §1). PCM16 in, JSON
 * frames out. The socket server owns no database state; every write goes through
 * the orchestrator → `/i/voice/*`.
 */
export class VoiceWsServer {
  private server: WebSocketServer | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private readonly sessions = new Map<string, Runtime>();
  private readonly byBranch = new Map<string, Set<Runtime>>();
  /** ADR-013 §4: `cart.updated` is routed by guest session, not branch. */
  private readonly byGuestSession = new Map<string, Runtime>();

  constructor(
    private readonly env: VoiceEnv,
    private readonly redis: Redis,
    private readonly client: InternalClient,
    private readonly metrics: Metrics,
    private readonly logger: Logger,
  ) {}

  async start(): Promise<void> {
    this.server = new WebSocketServer({ port: this.env.VOICE_WS_PORT, path: '/voice/stream' });
    this.server.on('connection', (ws, request) => {
      void this.onConnection(ws, request);
    });
    this.server.on('error', (error) => {
      this.logger.error({ err: error }, 'voice websocket server error');
    });

    this.heartbeat = setInterval(() => {
      for (const ws of this.server?.clients ?? []) {
        const socket = ws as WebSocket & { isAlive?: boolean };
        if (socket.isAlive === false) {
          socket.terminate();
          continue;
        }
        socket.isAlive = false;
        socket.ping();
      }
    }, 30_000);
    this.heartbeat.unref();
    this.logger.info({ port: this.env.VOICE_WS_PORT }, 'voice websocket server listening');
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const runtime of [...this.sessions.values()]) {
      await this.closeRuntime(runtime, 'gateway_shutdown');
    }
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    });
    this.server = null;
  }

  /** Menu stream hook: push an 86 to every active session in the branch. */
  onSoldOut(
    branchId: string,
    item: { menu_item_id: string; name: string; suggestions: string[] },
  ): void {
    for (const runtime of this.byBranch.get(branchId) ?? []) {
      runtime.menuItems = runtime.menuItems.map((entry) =>
        entry.id === item.menu_item_id ? { ...entry, sold_out: true } : entry,
      );
      this.refreshMenu(runtime);
      send(runtime.ws, {
        type: 'menu.item_sold_out',
        menu_item_id: item.menu_item_id,
        name: item.name,
        suggestions: item.suggestions,
      });
    }
    this.metrics.inc('rms_voice_menu_pushes_total', { type: 'sold_out' });
  }

  onRestored(branchId: string, item: { menu_item_id: string }): void {
    for (const runtime of this.byBranch.get(branchId) ?? []) {
      runtime.menuItems = runtime.menuItems.map((entry) =>
        entry.id === item.menu_item_id ? { ...entry, sold_out: false } : entry,
      );
      this.refreshMenu(runtime);
    }
    this.metrics.inc('rms_voice_menu_pushes_total', { type: 'restored' });
  }

  /**
   * Cart stream hook (ADR-013 §4): a tap on the guest PWA updates the durable
   * draft and emits `cart.updated`; this pushes the same snapshot to the open
   * voice socket as `cart.delta`. Stale versions are dropped, mirroring the
   * client rule in ADR-013 §3.
   */
  onCartUpdated(payload: CartUpdatedPayload): void {
    const runtime = this.byGuestSession.get(payload.guest_session_id);
    if (!runtime) return;
    if (payload.version <= runtime.lastCartVersion) {
      this.metrics.inc('rms_voice_cart_updates_total', { type: 'stale' });
      return;
    }
    runtime.lastCartVersion = payload.version;
    send(runtime.ws, { type: 'cart.delta', cart: payload });
  }

  private refreshMenu(runtime: Runtime): void {
    runtime.orchestrator.updateSnapshot(
      snapshotFromVoiceMenu({
        branchId: runtime.session.branch_id,
        branchName: runtime.session.branch_name,
        locale: runtime.session.locale,
        persona: runtime.session.persona,
        menuVersion: runtime.session.menu_version,
        items: runtime.menuItems,
      }),
    );
  }

  private async onConnection(ws: WebSocket, request: IncomingMessage): Promise<void> {
    const url = new URL(request.url ?? '/voice/stream', 'ws://localhost');
    const token = url.searchParams.get('token');
    const locale = url.searchParams.get('locale') ?? undefined;

    if (!token) {
      send(ws, {
        type: 'error',
        code: 'missing_token',
        message: 'A guest session token is required.',
        retryable: false,
      });
      ws.close(1008, 'missing token');
      return;
    }

    let runtime: Runtime;
    try {
      const session = await this.client.bootstrap(token, locale);
      const menu = await this.client.menuContext(session.session_id);
      const snapshot = snapshotFromVoiceMenu({
        branchId: session.branch_id,
        branchName: session.branch_name,
        locale: session.locale,
        persona: session.persona,
        menuVersion: session.menu_version,
        items: menu.items,
      });
      const adapters = createAdapters(this.env, session.providers);
      const model = createBranchModel({
        provider: session.providers.llm ?? this.env.LLM_PROVIDER,
        baseUrl: this.env.LLM_BASE_URL,
        apiKey: this.env.LLM_API_KEY,
        modelId: this.env.LLM_MODEL,
        menuItems: snapshot.items,
        locale: session.locale,
      });
      const port = new HttpAgentToolPort(this.client, session.guest_session_id, snapshot.items);
      const fsm = new VoiceFsm(this.redis, session.session_id);
      await fsm.create({
        locale: session.locale,
        branchId: session.branch_id,
        guestSessionId: session.guest_session_id,
        tableId: session.table_id,
      });

      const activeKey = `rms:voice:active:${session.guest_session_id}`;
      const claimed = await this.redis.set(
        activeKey,
        session.session_id,
        'EX',
        this.env.VOICE_MAX_ACTIVE_SECONDS,
        'NX',
      );
      if (claimed !== 'OK') {
        send(ws, {
          type: 'error',
          code: 'session_in_use',
          message: 'A voice session is already active for this table.',
          retryable: true,
        });
        ws.close(1008, 'session in use');
        return;
      }

      const reporter = new SessionReporter(this.client, session, this.logger);
      const orchestrator = new VoiceOrchestrator({
        port,
        fsm,
        adapters,
        session,
        snapshot,
        model,
        reporter,
        send: (frame) => {
          if (frame.type === 'cart.delta') {
            const cart = frame.cart as { version?: unknown } | null;
            if (typeof cart?.version === 'number') {
              runtime.lastCartVersion = Math.max(runtime.lastCartVersion, cart.version);
            }
          }
          send(ws, frame);
        },
        logger: this.logger,
        metrics: this.metrics,
      });

      runtime = {
        ws,
        session,
        fsm,
        adapters,
        orchestrator,
        menuItems: menu.items,
        activeKey,
        sttStarted: false,
        lastPartial: '',
        turnFinalized: false,
        finalTimer: null,
        lastCartVersion: 0,
        closed: false,
      };
      this.sessions.set(session.session_id, runtime);
      this.byGuestSession.set(session.guest_session_id, runtime);
      const branchSet = this.byBranch.get(session.branch_id) ?? new Set<Runtime>();
      branchSet.add(runtime);
      this.byBranch.set(session.branch_id, branchSet);
      this.metrics.addGauge('rms_voice_active_sessions', 1);
      this.metrics.inc('rms_voice_sessions_total', { outcome: 'started' });
      this.logger.info(
        {
          sessionId: session.session_id,
          branchId: session.branch_id,
          providers: adapters.providers,
        },
        'voice session opened',
      );
    } catch (error) {
      const status = error instanceof InternalApiError ? error.status : 500;
      this.logger.warn({ err: error }, 'voice session bootstrap failed');
      send(ws, {
        type: 'error',
        code: status === 401 ? 'invalid_token' : 'bootstrap_failed',
        message:
          status === 401
            ? 'This table session is no longer valid. Scan the QR code again.'
            : 'The voice waiter is unavailable right now.',
        retryable: status >= 500,
      });
      ws.close(1008, 'bootstrap failed');
      return;
    }

    send(ws, {
      type: 'session.ready',
      session_id: runtime.session.session_id,
      branch_id: runtime.session.branch_id,
      table_id: runtime.session.table_id,
      locale: runtime.session.locale,
      persona: runtime.session.persona,
      greeting: runtime.session.greeting,
      menu_version: runtime.session.menu_version,
      providers: runtime.adapters.providers,
    });
    void runtime.orchestrator.playGreeting(runtime.session.greeting);

    ws.on('pong', () => {
      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
    });
    ws.on('message', (data, isBinary) => {
      void this.onMessage(runtime, data as Buffer, isBinary);
    });
    ws.on('close', () => {
      void this.closeRuntime(runtime, 'client_closed');
    });
    ws.on('error', (error) => {
      this.logger.warn({ err: error, sessionId: runtime.session.session_id }, 'voice ws error');
    });
  }

  private async onMessage(runtime: Runtime, data: Buffer, isBinary: boolean): Promise<void> {
    if (isBinary) {
      await this.ensureStt(runtime);
      runtime.adapters.stt.pushAudio(data);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString('utf8'));
    } catch {
      send(runtime.ws, {
        type: 'error',
        code: 'bad_frame',
        message: 'Frames must be JSON or PCM16 audio.',
        retryable: true,
      });
      return;
    }

    const frame = voiceClientFrameSchema.safeParse(parsed);
    if (!frame.success) {
      send(runtime.ws, {
        type: 'error',
        code: 'bad_frame',
        message: 'Unsupported frame.',
        retryable: true,
      });
      return;
    }

    switch (frame.data.type) {
      case 'audio.start':
        await this.ensureStt(runtime);
        return;
      case 'audio.end':
      case 'turn.end':
        await this.finishTurn(runtime);
        return;
      case 'barge_in':
        runtime.orchestrator.bargeIn();
        return;
      case 'filters.set':
        await runtime.orchestrator.setAllergens(frame.data.allergens);
        return;
      case 'checkout':
        await runtime.orchestrator.checkout();
        return;
      case 'text.input':
        runtime.lastPartial = frame.data.text;
        send(runtime.ws, {
          type: 'transcript.final',
          text: frame.data.text,
          confidence: null,
        });
        await runtime.orchestrator.runTurn(frame.data.text, null);
        return;
      case 'session.close':
        await this.closeRuntime(runtime, 'client_closed');
        runtime.ws.close(1000, 'session closed');
        return;
    }
  }

  private async ensureStt(runtime: Runtime): Promise<void> {
    if (runtime.sttStarted) return;
    runtime.sttStarted = true;
    try {
      await runtime.adapters.stt.start({
        locale: runtime.session.locale,
        sampleRate: VOICE_SAMPLE_RATE_HZ,
        onPartial: (text, confidence) => {
          if (!text) return;
          runtime.lastPartial = text;
          send(runtime.ws, { type: 'transcript.partial', text, confidence });
          void runtime.fsm
            .snapshot()
            .then((snapshot) =>
              snapshot.state === 'listening'
                ? runtime.fsm.transition('transcribing')
                : snapshot.state,
            )
            .catch(() => undefined);
        },
        onFinal: (text, confidence) => {
          if (runtime.turnFinalized) return;
          runtime.turnFinalized = true;
          if (runtime.finalTimer) {
            clearTimeout(runtime.finalTimer);
            runtime.finalTimer = null;
          }
          send(runtime.ws, { type: 'transcript.final', text, confidence });
          void runtime.orchestrator.runTurn(text, confidence).finally(() => {
            runtime.turnFinalized = false;
            runtime.lastPartial = '';
          });
        },
        onError: (error) => {
          this.logger.warn(
            { err: error, sessionId: runtime.session.session_id },
            'stt adapter error',
          );
          send(runtime.ws, {
            type: 'error',
            code: 'stt_failed',
            message: 'I could not hear that. Please try again.',
            retryable: true,
          });
        },
      });
    } catch (error) {
      runtime.sttStarted = false;
      this.logger.warn({ err: error }, 'stt start failed');
      send(runtime.ws, {
        type: 'error',
        code: 'stt_unavailable',
        message: 'Voice input is unavailable. You can type instead.',
        retryable: true,
      });
    }
  }

  private async finishTurn(runtime: Runtime): Promise<void> {
    await this.ensureStt(runtime);
    runtime.turnFinalized = false;
    if (runtime.finalTimer) clearTimeout(runtime.finalTimer);
    runtime.finalTimer = setTimeout(() => {
      runtime.finalTimer = null;
      if (runtime.turnFinalized || !runtime.lastPartial) return;
      runtime.turnFinalized = true;
      send(runtime.ws, {
        type: 'transcript.final',
        text: runtime.lastPartial,
        confidence: null,
      });
      void runtime.orchestrator.runTurn(runtime.lastPartial, null).finally(() => {
        runtime.turnFinalized = false;
        runtime.lastPartial = '';
      });
    }, 3_000);

    try {
      await runtime.adapters.stt.endTurn();
    } catch (error) {
      this.logger.warn({ err: error }, 'stt endTurn failed');
      if (runtime.finalTimer) clearTimeout(runtime.finalTimer);
      runtime.finalTimer = null;
    }
  }

  private async closeRuntime(runtime: Runtime, reason: string): Promise<void> {
    if (runtime.closed) return;
    runtime.closed = true;
    if (runtime.finalTimer) clearTimeout(runtime.finalTimer);
    this.sessions.delete(runtime.session.session_id);
    if (this.byGuestSession.get(runtime.session.guest_session_id) === runtime) {
      this.byGuestSession.delete(runtime.session.guest_session_id);
    }
    const branchSet = this.byBranch.get(runtime.session.branch_id);
    branchSet?.delete(runtime);
    if (branchSet && branchSet.size === 0) this.byBranch.delete(runtime.session.branch_id);
    this.metrics.addGauge('rms_voice_active_sessions', -1);
    this.metrics.inc('rms_voice_sessions_total', { outcome: reason });
    await this.releaseActiveKey(runtime);
    await runtime.orchestrator.close();
    this.logger.info({ sessionId: runtime.session.session_id, reason }, 'voice session closed');
  }

  private async releaseActiveKey(runtime: Runtime): Promise<void> {
    await this.redis.del(runtime.activeKey).catch(() => undefined);
  }
}
