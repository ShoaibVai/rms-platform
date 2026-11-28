import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { CartUpdatedPayload } from '@rms/shared-types';
import { VoiceWsServer } from './session-server.js';
import type { VoiceEnv } from '../config/env.js';
import { Metrics } from '../core/metrics.js';
import type { InternalClient } from '../internal/client.js';

const SESSION = '00000000-0000-4000-8000-000000000017';
const AT = '2026-11-24T10:00:00.000Z';

function cart(version: number): CartUpdatedPayload {
  return {
    cart_id: '00000000-0000-4000-8000-000000000016',
    guest_session_id: SESSION,
    table_id: null,
    version,
    status: 'open',
    items: [],
    totals: {
      subtotal: '0.00',
      tax: '0.00',
      service_charge: '0.00',
      discount: '0.00',
      total: '0.00',
    },
    filters: { allergens: [] },
    allergy_flags: [],
    updated_at: AT,
  };
}

function makeServer(): {
  server: VoiceWsServer;
  frames: Array<{ type: string; cart?: { version: number } }>;
  runtime: { ws: unknown; lastCartVersion: number };
} {
  const server = new VoiceWsServer(
    {} as VoiceEnv,
    {} as Redis,
    {} as InternalClient,
    new Metrics(),
    { warn: () => undefined, info: () => undefined } as unknown as Logger,
  );
  const frames: Array<{ type: string; cart?: { version: number } }> = [];
  const ws = {
    readyState: WebSocket.OPEN,
    send: (data: string) => frames.push(JSON.parse(data)),
  };
  const runtime = { ws, lastCartVersion: 0 };
  const map = (server as unknown as { byGuestSession: Map<string, unknown> }).byGuestSession;
  map.set(SESSION, runtime);
  return { server, frames, runtime };
}

/**
 * ADR-013 §4: `cart.updated` from another device is pushed to the open voice
 * socket as `cart.delta`, and a version the socket already applied is dropped.
 */
describe('voice cart routing', () => {
  it('pushes a newer cart version and drops a stale one', () => {
    const { server, frames } = makeServer();

    server.onCartUpdated(cart(3));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.type).toBe('cart.delta');
    expect(frames[0]?.cart?.version).toBe(3);

    server.onCartUpdated(cart(3));
    expect(frames).toHaveLength(1);

    server.onCartUpdated(cart(4));
    expect(frames).toHaveLength(2);
    expect(frames[1]?.cart?.version).toBe(4);
  });

  it('ignores a cart for a session with no open socket', () => {
    const { server, frames } = makeServer();
    server.onCartUpdated({ ...cart(2), guest_session_id: '00000000-0000-4000-8000-000000000099' });
    expect(frames).toHaveLength(0);
  });
});
