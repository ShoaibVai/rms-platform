import type { Redis } from 'ioredis';
import type { VoiceFsmState } from '@rms/shared-types';
import { VOICE_MAX_CONSECUTIVE_FAILURES, VOICE_SESSION_TTL_SECONDS } from '@rms/shared-types';

const TRANSITIONS: Record<VoiceFsmState, readonly VoiceFsmState[]> = {
  idle: ['listening', 'speaking', 'handoff', 'closed'],
  listening: ['transcribing', 'idle', 'error', 'handoff', 'closed'],
  transcribing: ['thinking', 'error', 'handoff', 'closed'],
  thinking: ['toolcall', 'speaking', 'error', 'handoff', 'closed'],
  toolcall: ['thinking', 'error', 'handoff', 'closed'],
  speaking: ['listening', 'error', 'handoff', 'closed'],
  error: ['listening', 'handoff', 'closed'],
  handoff: ['closed'],
  closed: [],
};

export class InvalidTransitionError extends Error {
  constructor(from: VoiceFsmState, to: VoiceFsmState) {
    super(`invalid voice FSM transition ${from} → ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export interface FsmSnapshot {
  state: VoiceFsmState;
  failures: number;
  turns: number;
  cartFirstItemReported: boolean;
  locale: string;
  branchId: string;
  guestSessionId: string;
  tableId: string | null;
}

/**
 * Per-session conversation FSM in Redis, TTL 30 min (docs/architecture/04 §2).
 * The agent itself is stateless; this hash and the server-side cart are the only
 * cross-turn state.
 */
export class VoiceFsm {
  constructor(
    private readonly redis: Redis,
    private readonly sessionId: string,
  ) {}

  private get key(): string {
    return `rms:voice:fsm:${this.sessionId}`;
  }

  async create(input: {
    locale: string;
    branchId: string;
    guestSessionId: string;
    tableId: string | null;
  }): Promise<FsmSnapshot> {
    await this.redis
      .multi()
      .hset(this.key, {
        state: 'idle',
        failures: '0',
        turns: '0',
        locale: input.locale,
        branchId: input.branchId,
        guestSessionId: input.guestSessionId,
        tableId: input.tableId ?? '',
      })
      .expire(this.key, VOICE_SESSION_TTL_SECONDS)
      .exec();
    return this.snapshot();
  }

  async snapshot(): Promise<FsmSnapshot> {
    const raw = await this.redis.hgetall(this.key);
    const state = (raw.state ?? 'idle') as VoiceFsmState;
    return {
      state,
      failures: Number(raw.failures ?? 0),
      turns: Number(raw.turns ?? 0),
      cartFirstItemReported: raw.cartFirstItemReported === '1',
      locale: raw.locale ?? 'en',
      branchId: raw.branchId ?? '',
      guestSessionId: raw.guestSessionId ?? '',
      tableId: raw.tableId ? raw.tableId : null,
    };
  }

  async transition(to: VoiceFsmState): Promise<VoiceFsmState> {
    const snapshot = await this.snapshot();
    if (snapshot.state === to) return to;
    if (!TRANSITIONS[snapshot.state].includes(to)) {
      throw new InvalidTransitionError(snapshot.state, to);
    }
    await this.redis
      .multi()
      .hset(this.key, 'state', to)
      .expire(this.key, VOICE_SESSION_TTL_SECONDS)
      .exec();
    return to;
  }

  async bumpTurn(): Promise<number> {
    return this.redis
      .multi()
      .hincrby(this.key, 'turns', 1)
      .expire(this.key, VOICE_SESSION_TTL_SECONDS)
      .exec()
      .then((results) => Number((results?.[0]?.[1] as number | undefined) ?? 0));
  }

  async resetFailures(): Promise<void> {
    await this.redis
      .multi()
      .hset(this.key, 'failures', '0')
      .expire(this.key, VOICE_SESSION_TTL_SECONDS)
      .exec();
  }

  /** Returns true when this call is the three-failure handoff trigger. */
  async recordFailure(): Promise<{ failures: number; state: VoiceFsmState; handoff: boolean }> {
    const failures = await this.redis.hincrby(this.key, 'failures', 1);
    await this.redis.expire(this.key, VOICE_SESSION_TTL_SECONDS);
    if (failures >= VOICE_MAX_CONSECUTIVE_FAILURES) {
      await this.redis.hset(this.key, 'state', 'handoff');
      return { failures, state: 'handoff', handoff: true };
    }
    return { failures, state: (await this.snapshot()).state, handoff: false };
  }

  /** Atomically claim the one-shot `voice.cart_first_item` funnel event. */
  async claimCartFirstItem(): Promise<boolean> {
    const created = await this.redis.hsetnx(this.key, 'cartFirstItemReported', '1');
    if (created === 1) {
      await this.redis.expire(this.key, VOICE_SESSION_TTL_SECONDS);
    }
    return created === 1;
  }

  async close(): Promise<void> {
    await this.transition('closed').catch(() => undefined);
    await this.redis.expire(this.key, 60);
  }
}
