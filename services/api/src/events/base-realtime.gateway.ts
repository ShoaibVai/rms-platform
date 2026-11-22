import type { OnGatewayConnection, OnGatewayInit } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { Namespace } from '@rms/shared-types';
// Nest reads these classes from decorator metadata, so they must stay value imports.
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { RealtimeRegistry } from './realtime.registry.js';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { ReplayService } from './replay.service.js';

export function handshakeToken(socket: Socket): string | null {
  const auth = socket.handshake.auth as { token?: unknown };
  if (typeof auth.token === 'string' && auth.token.length > 0) return auth.token;
  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string') {
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() === 'bearer' && token) return token;
  }
  return null;
}

/**
 * Shared lifecycle: authenticate, join authorized rooms, then replay missed events.
 * A failed handshake is disconnected without leaking why (TEC-09).
 */
export abstract class BaseRealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  protected abstract readonly namespace: Namespace;

  constructor(
    protected readonly registry: RealtimeRegistry,
    protected readonly replay: ReplayService,
  ) {}

  afterInit(server: unknown): void {
    this.registry.register(this.namespace, server);
  }

  async handleConnection(socket: Socket): Promise<void> {
    try {
      await this.authenticate(socket);
      const branches = (socket.data.branches as string[] | undefined) ?? [];
      await this.replay.replay(socket, branches);
    } catch {
      socket.disconnect(true);
    }
  }

  protected abstract authenticate(socket: Socket): Promise<void>;

  protected setBranches(socket: Socket, branches: string[]): void {
    socket.data.branches = branches;
  }

  protected async join(socket: Socket, ...joined: string[]): Promise<void> {
    await socket.join(joined);
  }
}
