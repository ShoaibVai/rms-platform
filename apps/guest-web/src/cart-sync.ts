import type { Cart, CartAddItemRequest, CartCheckoutResponse, CartLine } from '@rms/shared-types';
import {
  createGuestAgentClient,
  createGuestCartClient,
  enqueueGuestCartWrite,
  isStaleCart,
  useMirroredQuery,
  useOnline,
  type GuestCartWrite,
} from '@rms/ui-kit';
import { useQueryClient } from '@tanstack/react-query';
import { api, outbox } from './api.js';
import { applyCartOverlay, useCartOverlay, type PendingAdd } from './cart.js';

/**
 * Server-cart binding for the guest PWA (ADR-013).
 *
 * Reads go through TanStack Query over `GET /g/cart`; online mutations return the
 * new snapshot and replace the cache; offline mutations are queued in the Dexie
 * outbox and mirrored into the overlay until replay settles them. The cart is
 * never keyed by a session id from the UI — the guest token carries identity.
 */

export const cartClient = createGuestCartClient(api);
export const agentClient = createGuestAgentClient(api);

export function cartQueryKey(branchId: string): readonly [string, string] {
  return ['cart', branchId];
}

export function useGuestCart(branchId: string) {
  // ADR-006: the durable cart also survives an offline cold reload.
  const query = useMirroredQuery(`cart:${branchId}`, {
    queryKey: cartQueryKey(branchId),
    queryFn: () => cartClient.read(),
    staleTime: 10_000,
    // Before the table session is minted there is no guest token to scope the cart.
    enabled: branchId.length > 0,
  });
  const ops = useCartOverlay((state) => state.ops);

  return {
    ...query,
    /** Last known server snapshot (no overlay) — the optimistic-concurrency base. */
    serverCart: query.data ?? null,
    cart: query.data ? applyCartOverlay(query.data, ops) : null,
    pending: ops.length,
  };
}

export interface CartActions {
  add: (input: CartAddItemRequest, display: PendingAdd) => Promise<void>;
  setQty: (line: CartLine, qty: number) => Promise<void>;
  removeItem: (line: CartLine) => Promise<void>;
  setAllergens: (allergens: string[]) => Promise<void>;
  checkout: () => Promise<CartCheckoutResponse>;
  refresh: () => Promise<void>;
}

export function useCartActions(branchId: string): CartActions {
  const queryClient = useQueryClient();
  const online = useOnline();
  const push = useCartOverlay((state) => state.push);
  const key = cartQueryKey(branchId);

  const latest = (): Cart | null => queryClient.getQueryData<Cart>(key) ?? null;
  const apply = (cart: Cart): void => {
    queryClient.setQueryData(key, cart);
  };
  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: key });
  };

  /** Queue the write and hand back its idempotency key for the overlay row. */
  const enqueue = async (write: GuestCartWrite): Promise<string> =>
    (await enqueueGuestCartWrite(outbox, write)).key;

  return {
    add: async (input, display) => {
      if (!online) {
        const queuedKey = await enqueue({ kind: 'add', body: input });
        push({ key: queuedKey, kind: 'add', add: display });
        return;
      }
      apply(await cartClient.add(input));
    },
    setQty: async (line, qty) => {
      if (qty <= 0) {
        await removeLine(line);
        return;
      }
      if (!online) {
        const queuedKey = await enqueue({ kind: 'patch', lineId: line.line_id, body: { qty } });
        push({ key: queuedKey, kind: 'qty', line_id: line.line_id, qty });
        return;
      }
      try {
        const version = latest()?.version;
        apply(
          await cartClient.patch(line.line_id, {
            qty,
            ...(version === undefined ? {} : { cart_version: version }),
          }),
        );
      } catch (error) {
        if (isStaleCart(error)) await refresh();
        throw error;
      }
    },
    removeItem: removeLine,
    setAllergens: async (allergens) => {
      if (!online) {
        const queuedKey = await enqueue({ kind: 'filters', body: { allergens } });
        push({ key: queuedKey, kind: 'filters', allergens });
        return;
      }
      apply(await cartClient.setFilters({ allergens }));
    },
    checkout: async () => cartClient.checkout({ cart_version: latest()?.version ?? 0 }),
    refresh,
  };

  async function removeLine(line: CartLine): Promise<void> {
    if (!online) {
      const queuedKey = await enqueue({ kind: 'remove', lineId: line.line_id });
      push({ key: queuedKey, kind: 'remove', line_id: line.line_id });
      return;
    }
    apply(await cartClient.remove(line.line_id));
  }
}
