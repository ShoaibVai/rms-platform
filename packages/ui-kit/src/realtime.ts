import { io } from 'socket.io-client';
import {
  REALTIME_EVENT,
  STATE_RESYNC,
  type Namespace,
  type RealtimeEnvelope,
} from '@rms/shared-types';

/**
 * The only place app code touches the socket protocol (ADR-002).
 *
 * Reconnect sends `last_event_id` in the handshake; the server replays missed
 * events for the joined rooms and then resumes live. `state.resync` means the
 * cursor fell outside the replay window - the caller takes a REST snapshot.
 */
export interface RealtimeOptions {
  namespace: Namespace;
  token: string;
  /** localStorage key for the per-app cursor (e.g. `rms.kds.lastEventId`). */
  cursorKey: string;
  baseUrl?: string;
  orderId?: string;
  station?: string;
  onEvent: (envelope: RealtimeEnvelope) => void;
  onResync: () => void;
  onStatus?: (status: 'connected' | 'disconnected') => void;
}

export interface RealtimeConnection {
  disconnect(): void;
  lastEventId(): number | null;
}

export function connectRealtime(options: RealtimeOptions): RealtimeConnection {
  const origin = (options.baseUrl ?? '').replace(/\/$/, '') || window.location.origin;

  const readCursor = (): number | null => {
    const raw = window.localStorage.getItem(options.cursorKey);
    const value = Number(raw);
    return raw !== null && Number.isInteger(value) && value >= 0 ? value : null;
  };

  const socket = io(`${origin}${options.namespace}`, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5_000,
    // Re-read the cursor on every handshake so a reconnect replays from the
    // latest event this client actually saw.
    auth: (complete: (data: Record<string, unknown>) => void) => {
      complete({
        token: options.token,
        last_event_id: readCursor() ?? undefined,
        order_id: options.orderId,
        station: options.station,
      });
    },
  });

  socket.on('connect', () => options.onStatus?.('connected'));
  socket.on('disconnect', () => options.onStatus?.('disconnected'));

  socket.on(REALTIME_EVENT, (message: unknown) => {
    const candidate = message as { type?: unknown; id?: unknown };
    if (candidate?.type === STATE_RESYNC) {
      window.localStorage.removeItem(options.cursorKey);
      options.onResync();
      return;
    }
    if (typeof candidate?.id !== 'number' || typeof candidate?.type !== 'string') return;
    window.localStorage.setItem(options.cursorKey, String(candidate.id));
    options.onEvent(candidate as RealtimeEnvelope);
  });

  return {
    disconnect: () => socket.disconnect(),
    lastEventId: readCursor,
  };
}
