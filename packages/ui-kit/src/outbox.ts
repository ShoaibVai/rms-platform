import Dexie, { type Table } from 'dexie';
import { ApiError, type RequestOptions } from './api.js';

/**
 * Offline mutation outbox (ADR-006, UI-26/UI-43).
 *
 * Writes land here first with a client-generated `Idempotency-Key`, replay in
 * order on reconnect, and are removed only once the server confirms. Terminal
 * 4xx (sold out, forbidden) is surfaced to the caller and dropped; network/5xx
 * keeps the entry for the next flush.
 */

export interface QueuedWrite {
  id?: number;
  key: string;
  label: string;
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  createdAt: number;
}

export interface OutboxTransport {
  request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<T>;
}

export interface FlushResult {
  sent: number;
  remaining: number;
  accepted: Array<{ write: QueuedWrite; response: unknown }>;
  rejected: Array<{ write: QueuedWrite; status: number; message: string }>;
}

class OutboxDb extends Dexie {
  entries!: Table<QueuedWrite, number>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({ entries: '++id, key, createdAt' });
  }
}

export class Outbox {
  private readonly db: OutboxDb;
  private flushing: Promise<FlushResult> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    name: string,
    private readonly transport: OutboxTransport,
  ) {
    this.db = new OutboxDb(name);
  }

  async enqueue(
    write: Omit<QueuedWrite, 'id' | 'key' | 'createdAt'> & { key?: string },
  ): Promise<QueuedWrite> {
    const entry: QueuedWrite = {
      ...write,
      key: write.key ?? crypto.randomUUID(),
      createdAt: Date.now(),
    };
    await this.db.entries.add(entry);
    this.emit();
    return entry;
  }

  async count(): Promise<number> {
    return this.db.entries.count();
  }

  async list(): Promise<QueuedWrite[]> {
    return this.db.entries.orderBy('id').toArray();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Replay in insertion order. Safe to call concurrently — only one flush runs. */
  flush(): Promise<FlushResult> {
    if (!this.flushing) {
      this.flushing = this.runFlush().finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async runFlush(): Promise<FlushResult> {
    const result: FlushResult = { sent: 0, remaining: 0, accepted: [], rejected: [] };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      result.remaining = await this.count();
      return result;
    }

    const queued = await this.list();
    for (const write of queued) {
      try {
        const response = await this.transport.request(write.method, write.path, write.body, {
          idempotencyKey: write.key,
        });
        if (write.id !== undefined) await this.db.entries.delete(write.id);
        result.sent += 1;
        result.accepted.push({ write, response });
        this.emit();
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        const terminal =
          error instanceof ApiError &&
          status >= 400 &&
          status < 500 &&
          status !== 408 &&
          status !== 429 &&
          status !== 0;

        if (terminal && write.id !== undefined) {
          // Server-authoritative rejection (e.g. sold out): drop it and tell the UI.
          result.rejected.push({
            write,
            status,
            message: error instanceof Error ? error.message : 'Rejected',
          });
          await this.db.entries.delete(write.id);
          this.emit();
          continue;
        }
        // Network/5xx: keep this and everything behind it for the next flush.
        break;
      }
    }

    result.remaining = await this.count();
    return result;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
