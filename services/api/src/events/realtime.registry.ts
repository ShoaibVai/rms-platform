import { Injectable } from '@nestjs/common';
import type { Namespace } from 'socket.io';
import { REALTIME_EVENT } from '@rms/shared-types';

function asNamespace(server: unknown, namespace: string): Namespace {
  const candidate = server as { name?: string; of?: (name: string) => Namespace };
  if (typeof candidate.name === 'string') return server as Namespace;
  if (typeof candidate.of === 'function') return candidate.of(namespace);
  return server as Namespace;
}

/** Keeps the Socket.IO namespace instances so `events/` is the only emitter (ADR-002). */
@Injectable()
export class RealtimeRegistry {
  private readonly servers = new Map<string, Namespace>();

  register(namespace: string, server: unknown): void {
    this.servers.set(namespace, asNamespace(server, namespace));
  }

  emit(namespace: string, room: string, message: unknown): void {
    const server = this.servers.get(namespace);
    if (!server) return;
    server.to(room).emit(REALTIME_EVENT, message);
  }

  emitToSocket(namespace: string, socketId: string, message: unknown): void {
    const server = this.servers.get(namespace);
    if (!server) return;
    server.to(socketId).emit(REALTIME_EVENT, message);
  }
}
