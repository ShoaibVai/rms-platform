import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Outbox, FlushResult } from './outbox.js';

function subscribeOnline(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

export interface HashRoute {
  path: string;
  navigate: (path: string) => void;
}

/** Tiny hash router: PWAs are served from sub-paths (`/guest/`, `/kds/`) where a real router adds no value. */
export function useHashRoute(fallback = '/'): HashRoute {
  const read = (): string => {
    const raw = window.location.hash.replace(/^#/, '');
    return raw.length > 0 ? raw : fallback;
  };
  const [path, setPath] = useState(read);

  useEffect(() => {
    const onChange = (): void => setPath(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, [fallback]);

  const navigate = useCallback((next: string) => {
    window.location.hash = next;
  }, []);

  return { path, navigate };
}

export function useOutboxCount(outbox: Outbox): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let active = true;
    const refresh = (): void => {
      void outbox.count().then((value) => {
        if (active) setCount(value);
      });
    };
    refresh();
    const unsubscribe = outbox.subscribe(refresh);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [outbox]);

  return count;
}

/** Flush on mount, on reconnect and whenever a new write is queued. */
export function useOutboxFlush(
  outbox: Outbox,
  onSettled?: (result: FlushResult) => void,
  options: { enabled?: boolean } = {},
): { flush: () => void; lastResult: FlushResult | null } {
  const enabled = options.enabled ?? true;
  const online = useOnline();
  const [lastResult, setLastResult] = useState<FlushResult | null>(null);
  // Keep the callback out of `flush`'s identity: an inline handler used to make
  // `flush` change every render, re-triggering the flush effect continuously.
  const settledRef = useRef(onSettled);
  useEffect(() => {
    settledRef.current = onSettled;
  }, [onSettled]);

  const flush = useCallback(() => {
    void outbox.flush().then((result) => {
      setLastResult(result);
      settledRef.current?.(result);
    });
  }, [outbox]);

  useEffect(() => {
    if (enabled && online) flush();
  }, [enabled, online, flush]);

  useEffect(() => {
    if (!enabled) return undefined;
    return outbox.subscribe(() => flush());
  }, [enabled, outbox, flush]);

  return { flush, lastResult };
}

/** Ticking clock for aging widgets (KDS). One interval per app screen. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
