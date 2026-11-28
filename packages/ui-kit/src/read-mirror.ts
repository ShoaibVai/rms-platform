import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import Dexie, { type Table } from 'dexie';
import { useEffect, useState } from 'react';

/**
 * IndexedDB read mirrors (ADR-006 §1).
 *
 * The Dexie outbox keeps queued mutations across a cold reload; this keeps the
 * last good **reads** too — menu, floor plan, open KDS tickets and the durable
 * cart. Without it, an offline reload shows the shell but no content even though
 * the writes would still replay.
 *
 * The mirror is a cache, never a source of truth: the server response always
 * wins, and a mutation that updates the TanStack cache is persisted as well.
 */

export interface MirrorRecord {
  key: string;
  value: unknown;
  updatedAt: number;
}

class MirrorDb extends Dexie {
  entries!: Table<MirrorRecord, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({ entries: 'key, updatedAt' });
  }
}

export class ReadMirror {
  private readonly db: MirrorDb;

  constructor(name = 'rms-read-cache') {
    this.db = new MirrorDb(name);
  }

  async get<T>(key: string): Promise<T | null> {
    const row = await this.db.entries.get(key);
    return row ? (row.value as T) : null;
  }

  async put(key: string, value: unknown): Promise<void> {
    await this.db.entries.put({ key, value, updatedAt: Date.now() });
  }

  async remove(key: string): Promise<void> {
    await this.db.entries.delete(key);
  }

  async clear(): Promise<void> {
    await this.db.entries.clear();
  }
}

/** One connection per page; every app imports this instance. */
export const readMirror = new ReadMirror();

export function createReadMirror(name?: string): ReadMirror {
  return new ReadMirror(name);
}

/**
 * `useQuery` plus a persisted last-good value.
 *
 * While the network query is pending or has failed, the mirrored value is
 * returned as `data` and the error/pending flags are suppressed, so existing
 * screens render cached content instead of an error state. When the request
 * succeeds (or a mutation updates the cache), the new value is written back.
 */
export function useMirroredQuery<T>(
  key: string,
  options: UseQueryOptions<T>,
  mirror: ReadMirror = readMirror,
) {
  const [cached, setCached] = useState<T | null>(null);
  const query = useQuery(options);

  useEffect(() => {
    let active = true;
    setCached(null);
    void mirror
      .get<T>(key)
      .then((value) => {
        if (active) setCached(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [key, mirror]);

  useEffect(() => {
    if (query.data !== undefined) {
      void mirror.put(key, query.data).catch(() => undefined);
    }
  }, [key, mirror, query.data]);

  const data = query.data !== undefined ? query.data : (cached ?? undefined);
  return {
    ...query,
    data,
    isPending: query.isPending && data === undefined,
    isError: query.isError && data === undefined,
  };
}
