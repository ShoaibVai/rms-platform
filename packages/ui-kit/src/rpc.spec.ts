import { describe, expect, it } from 'vitest';
import { createRmsClient } from './rpc.js';
import type { RmsClient, RpcRequest } from './rpc.js';

interface Recorded {
  url: string;
  method: string;
  headers: Headers;
}

function stubFetch(payload: unknown, status = 200): { calls: Recorded[]; fetch: typeof fetch } {
  const calls: Recorded[] = [];
  const impl: typeof globalThis.fetch = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: new Headers(init?.headers),
    });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, fetch: impl };
}

describe('createRmsClient', () => {
  it('builds the path from AppType and attaches the bearer token', async () => {
    const stub = stubFetch({ items: [], etag: '"menu:v1"', menu_version: 1 });
    const client = createRmsClient({
      baseUrl: 'https://rms.test/',
      token: () => 'guest-token',
      fetch: stub.fetch,
    });

    const response = await client.g.menu.$get();
    const body = await response.json();

    expect(stub.calls[0]?.url).toBe('https://rms.test/g/menu');
    expect(stub.calls[0]?.method).toBe('GET');
    expect(stub.calls[0]?.headers.get('authorization')).toBe('Bearer guest-token');
    expect(stub.calls[0]?.headers.get('idempotency-key')).toBeNull();
    expect(body).toMatchObject({ menu_version: 1 });
  });

  it('adds an Idempotency-Key to mutations but not to reads', async () => {
    const stub = stubFetch({ ok: true });
    const client = createRmsClient({ baseUrl: 'https://rms.test', fetch: stub.fetch });

    await client.s.kds.lines[':lineId'].bump.$post({
      param: { lineId: '2f4a6d1e-1a2b-4c3d-8e4f-5a6b7c8d9e0f' },
    });

    const call = stub.calls[0];
    expect(call?.url).toBe(
      'https://rms.test/s/kds/lines/2f4a6d1e-1a2b-4c3d-8e4f-5a6b7c8d9e0f/bump',
    );
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('types request bodies from zValidator (ADR-015)', () => {
    // Body type flows from `zValidator('json', createOrderSchema)` into hc.
    type CreateOrderBody = RpcRequest<RmsClient['g']['orders']['$post']>['json'];
    const valid: CreateOrderBody = { items: [{ menu_item_id: 'item', qty: 2 }] };
    expect(valid.items[0]?.qty).toBe(2);

    // Compile-time only: never invoked (a runtime call would hit the network).
    const compileTimeCheck = (client: RmsClient): void => {
      // @ts-expect-error qty is numeric in the schema; a string must not type-check
      void client.g.orders.$post({ json: { items: [{ menu_item_id: 'item', qty: 'two' }] } });
      // @ts-expect-error zValidator makes the json body required
      void client.g.orders.$post();
    };
    void compileTimeCheck;
  });
});
