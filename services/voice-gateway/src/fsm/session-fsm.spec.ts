import { describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { InvalidTransitionError, VoiceFsm } from './session-fsm.js';

class MemoryRedis {
  private readonly hashes = new Map<string, Map<string, string>>();

  private hash(key: string): Map<string, string> {
    let value = this.hashes.get(key);
    if (!value) {
      value = new Map();
      this.hashes.set(key, value);
    }
    return value;
  }

  async hset(key: string, field: string | Record<string, string>, value?: string): Promise<number> {
    const hash = this.hash(key);
    if (typeof field === 'object') {
      for (const [name, entry] of Object.entries(field)) hash.set(name, entry);
    } else if (value !== undefined) {
      hash.set(field, value);
    }
    return 1;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return Object.fromEntries(this.hash(key));
  }

  async expire(): Promise<number> {
    return 1;
  }

  async hincrby(key: string, field: string, delta: number): Promise<number> {
    const hash = this.hash(key);
    const next = Number(hash.get(field) ?? 0) + delta;
    hash.set(field, String(next));
    return next;
  }

  async hsetnx(key: string, field: string, value: string): Promise<number> {
    const hash = this.hash(key);
    if (hash.has(field)) return 0;
    hash.set(field, value);
    return 1;
  }

  multi(): {
    hset: (key: string, field: string | Record<string, string>, value?: string) => unknown;
    expire: () => unknown;
    hincrby: (key: string, field: string, delta: number) => unknown;
    exec: () => Promise<Array<[null, unknown]>>;
  } {
    const results: Array<[null, unknown]> = [];
    const chain = {
      hset: (key: string, field: string | Record<string, string>, value?: string) => {
        void this.hset(key, field, value);
        results.push([null, 1]);
        return chain;
      },
      expire: () => {
        results.push([null, 1]);
        return chain;
      },
      hincrby: (key: string, field: string, delta: number) => {
        void this.hincrby(key, field, delta).then((value) => {
          results.push([null, value]);
        });
        return chain;
      },
      exec: async () => results,
    };
    return chain;
  }
}

function fsm(): VoiceFsm {
  return new VoiceFsm(new MemoryRedis() as unknown as Redis, 'session-1');
}

describe('voice session FSM', () => {
  it('walks the documented happy path', async () => {
    const machine = fsm();
    await machine.create({
      locale: 'en',
      branchId: 'branch-1',
      guestSessionId: 'guest-1',
      tableId: null,
    });
    expect((await machine.snapshot()).state).toBe('idle');

    await machine.transition('listening');
    await machine.transition('transcribing');
    await machine.transition('thinking');
    await machine.transition('toolcall');
    await machine.transition('thinking');
    await machine.transition('speaking');
    await machine.transition('listening');
    expect((await machine.snapshot()).state).toBe('listening');
  });

  it('rejects illegal transitions', async () => {
    const machine = fsm();
    await machine.create({
      locale: 'en',
      branchId: 'branch-1',
      guestSessionId: 'guest-1',
      tableId: null,
    });
    await expect(machine.transition('thinking')).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it('hands off after three consecutive failures', async () => {
    const machine = fsm();
    await machine.create({
      locale: 'en',
      branchId: 'branch-1',
      guestSessionId: 'guest-1',
      tableId: null,
    });
    await machine.transition('listening');
    expect((await machine.recordFailure()).handoff).toBe(false);
    expect((await machine.recordFailure()).handoff).toBe(false);
    const third = await machine.recordFailure();
    expect(third.handoff).toBe(true);
    expect(third.state).toBe('handoff');
  });

  it('claims the cart-first-item funnel event exactly once', async () => {
    const machine = fsm();
    await machine.create({
      locale: 'en',
      branchId: 'branch-1',
      guestSessionId: 'guest-1',
      tableId: null,
    });
    expect(await machine.claimCartFirstItem()).toBe(true);
    expect(await machine.claimCartFirstItem()).toBe(false);
    expect((await machine.snapshot()).cartFirstItemReported).toBe(true);
  });
});
