import { useCallback, useMemo, useSyncExternalStore } from 'react';

/**
 * Explicit active branch for multi-branch staff (ADR-004 / Stage 5).
 *
 * `branch_ids[0]` is not a choice: a manager assigned to two branches must be
 * able to work in the second one. The selection is persisted per origin and
 * always validated against the token scope, so a stale value from another
 * session can never widen access.
 */

const STORAGE_KEY = 'rms.activeBranch';
const listeners = new Set<() => void>();

function readStored(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

/** Pure: prefer the stored branch when it is still inside the token scope. */
export function pickActiveBranch(stored: string | null, branchIds: readonly string[]): string {
  if (stored && branchIds.includes(stored)) return stored;
  return branchIds[0] ?? '';
}

export function resolveActiveBranch(branchIds: readonly string[]): string {
  return pickActiveBranch(readStored(), branchIds);
}

export function setActiveBranch(branchId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, branchId);
  } catch {
    // Private mode: listeners still update for this tab.
  }
  emit();
}

export function clearActiveBranch(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/** `[activeBranchId, setActiveBranch]`, scoped to the token's branch list. */
export function useActiveBranch(
  branchIds: readonly string[],
): [string, (branchId: string) => void] {
  const scope = branchIds.join(',');
  const ids = useMemo(() => (scope ? scope.split(',') : []), [scope]);
  const getSnapshot = useCallback(() => resolveActiveBranch(ids), [ids]);
  const getServerSnapshot = useCallback(() => ids[0] ?? '', [ids]);
  const branchId = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const set = useCallback(
    (next: string) => {
      if (ids.includes(next)) setActiveBranch(next);
    },
    [ids],
  );
  return [branchId, set];
}

/** Branch picker; renders nothing for a single-branch token. */
export function BranchSelect({
  branchIds,
  value,
  onChange,
  label = 'Branch',
  className,
}: {
  branchIds: readonly string[];
  value: string;
  onChange: (branchId: string) => void;
  label?: string;
  className?: string;
}): JSX.Element | null {
  if (branchIds.length <= 1) return null;
  return (
    <select
      aria-label={label}
      className={className ?? 'rms-select text-xs'}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {branchIds.map((id) => (
        <option key={id} value={id}>
          {id.slice(0, 8)}
        </option>
      ))}
    </select>
  );
}
