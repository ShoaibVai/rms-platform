import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiError, type RequestOptions } from './api.js';
import { Outbox, type OutboxTransport } from './outbox.js';

function outboxWith(transport: OutboxTransport): Outbox {
  return new Outbox(`rms-outbox-test-${randomUUID()}`, transport);
}

/** Small typed adapter so each test only supplies the behaviour it cares about. */
function transportFrom(
  handler: (method: string, path: string, options?: RequestOptions) => Promise<unknown>,
): OutboxTransport {
  return {
    request: <T>(
      method: string,
      path: string,
      _body?: unknown,
      options?: RequestOptions,
    ): Promise<T> => handler(method, path, options) as Promise<T>,
  };
}

describe('offline outbox (ADR-006)', () => {
  it('replays queued writes in order with the original idempotency key', async () => {
    const calls: Array<{ path: string; key: string | undefined }> = [];
    const outbox = outboxWith(
      transportFrom(async (_method, path, options) => {
        calls.push({ path, key: options?.idempotencyKey });
        return {};
      }),
    );

    const first = await outbox.enqueue({
      method: 'POST',
      path: '/g/orders',
      body: {},
      label: 'order',
    });
    const second = await outbox.enqueue({
      method: 'POST',
      path: '/s/kds/lines/x/bump',
      label: 'bump',
    });
    expect(await outbox.count()).toBe(2);

    const result = await outbox.flush();

    expect(result.sent).toBe(2);
    expect(result.remaining).toBe(0);
    expect(calls.map((call) => call.path)).toEqual(['/g/orders', '/s/kds/lines/x/bump']);
    expect(calls.map((call) => call.key)).toEqual([first.key, second.key]);
  });

  it('drops a server-rejected write and keeps going', async () => {
    const outbox = outboxWith(
      transportFrom(async (_method, path) => {
        if (path === '/g/orders') throw new ApiError(409, null);
        return {};
      }),
    );

    await outbox.enqueue({ method: 'POST', path: '/g/orders', body: {}, label: 'order' });
    await outbox.enqueue({ method: 'POST', path: '/g/human-help', body: {}, label: 'help' });

    const result = await outbox.flush();

    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]?.status).toBe(409);
    expect(result.sent).toBe(1);
    expect(result.remaining).toBe(0);
  });

  it('keeps everything queued when the network fails', async () => {
    const outbox = outboxWith(
      transportFrom(async () => {
        throw new ApiError(0, null);
      }),
    );

    await outbox.enqueue({ method: 'POST', path: '/g/orders', body: {}, label: 'order' });
    await outbox.enqueue({ method: 'POST', path: '/g/orders', body: {}, label: 'order' });

    const result = await outbox.flush();

    expect(result.sent).toBe(0);
    expect(result.remaining).toBe(2);
  });
});
