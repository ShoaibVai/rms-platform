import type { CartLine } from '@rms/shared-types';
import {
  ApiError,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Skeleton,
  formatMoney,
  isStaleCart,
  problemText,
  staleCartSnapshot,
  useOnline,
} from '@rms/ui-kit';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { outbox } from '../api.js';
import { cartLineTotal, cartSubtotal, isPendingLine, useCartOverlay } from '../cart.js';
import { cartQueryKey, useCartActions, useGuestCart } from '../cart-sync.js';
import type { GuestSession } from '../session.js';

const ALLERGIES = ['peanuts', 'tree nuts', 'dairy', 'gluten', 'shellfish', 'egg'];

/**
 * SCR-05 / CUS-08: the cart is the durable server draft (ADR-013). Every row has
 * a `line_id` from the server; quantities and removal are version-checked so a
 * stale tab cannot overwrite a change made on another device or by the agent.
 */
export function CartScreen({
  session,
  onMenu,
  onQueued,
  onOrder,
}: {
  session: GuestSession;
  onMenu: () => void;
  onQueued: () => void;
  onOrder: (id: string) => void;
}): JSX.Element {
  const { cart, isPending, refetch, pending } = useGuestCart(session.branch.id);
  const actions = useCartActions(session.branch.id);
  const queryClient = useQueryClient();
  const resetOverlay = useCartOverlay((state) => state.reset);
  const online = useOnline();

  const [busyLine, setBusyLine] = useState<string | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [soldOut, setSoldOut] = useState(false);

  /** `409 stale-cart`: adopt the server snapshot, keep the guest on the page. */
  const recoverStale = async (caught: unknown): Promise<boolean> => {
    if (!isStaleCart(caught)) return false;
    const snapshot = staleCartSnapshot(caught);
    if (snapshot) queryClient.setQueryData(cartQueryKey(session.branch.id), snapshot);
    await actions.refresh();
    setNotice('Cart updated on another device — we loaded the latest items.');
    return true;
  };

  const changeQty = async (line: CartLine, qty: number): Promise<void> => {
    setError(null);
    setBusyLine(line.line_id);
    try {
      await actions.setQty(line, qty);
    } catch (caught) {
      if (!(await recoverStale(caught))) setError(problemText(caught));
    } finally {
      setBusyLine(null);
    }
  };

  const removeLine = async (line: CartLine): Promise<void> => {
    setError(null);
    setBusyLine(line.line_id);
    try {
      await actions.removeItem(line);
    } catch (caught) {
      if (!(await recoverStale(caught))) setError(problemText(caught));
    } finally {
      setBusyLine(null);
    }
  };

  const toggleAllergen = async (allergy: string): Promise<void> => {
    if (!cart) return;
    const active = cart.filters.allergens.includes(allergy);
    const next = active
      ? cart.filters.allergens.filter((value) => value !== allergy)
      : [...cart.filters.allergens, allergy];
    setError(null);
    try {
      await actions.setAllergens(next);
    } catch (caught) {
      setError(problemText(caught));
    }
  };

  const placeOrder = async (): Promise<void> => {
    if (!cart) return;
    setCheckingOut(true);
    setError(null);
    setSoldOut(false);

    if (!online) {
      // ADR-006 + ADR-013 §5: queue the versioned checkout behind the pending cart
      // writes. Each queued cart mutation bumps `version` by exactly one, so the
      // replay predicts the version the server will hold; if another device moved
      // first, the replay gets `stale-cart` and the guest is told instead of
      // silently losing a tapped item.
      await outbox.enqueue({
        method: 'POST',
        path: '/g/cart/checkout',
        body: { cart_version: cart.version + pending },
        label: 'Place order',
      });
      resetOverlay();
      onQueued();
      setCheckingOut(false);
      return;
    }

    try {
      const created = await actions.checkout();
      resetOverlay();
      await queryClient.invalidateQueries({ queryKey: cartQueryKey(session.branch.id) });
      onOrder(created.order.id);
    } catch (caught) {
      if (await recoverStale(caught)) {
        // Keep the guest on the cart with the refreshed snapshot.
      } else if (caught instanceof ApiError && caught.isConflict) {
        setSoldOut(true);
        setError('An item just sold out. Please review your order.');
        await queryClient.invalidateQueries({ queryKey: ['menu'] });
      } else {
        setError(problemText(caught));
      }
    } finally {
      setCheckingOut(false);
    }
  };

  // Cached data always wins over a failed background refetch (ADR-006: an
  // offline guest keeps the last known cart, it never becomes an error page).
  if (!cart) {
    if (isPending) {
      return (
        <div className="guest-shell space-y-4 pt-5">
          <h1 className="rms-display m-0 text-3xl">Your order</h1>
          <Skeleton lines={4} />
        </div>
      );
    }
    return (
      <div className="guest-shell space-y-4 pt-5">
        <h1 className="rms-display m-0 text-3xl">Your order</h1>
        <ErrorState message="We could not load your order." onRetry={() => void refetch()} />
      </div>
    );
  }

  if (cart.items.length === 0) {
    return (
      <div className="guest-shell pt-6">
        <EmptyState
          title="Your order is empty"
          hint="Pick something from the menu — the kitchen is ready."
          action={<Button onClick={onMenu}>Back to menu</Button>}
        />
      </div>
    );
  }

  return (
    <div className="guest-shell space-y-5 pt-5">
      <h1 className="rms-display m-0 text-3xl">Your order</h1>

      {notice ? (
        <p className="m-0 rounded-lg border border-line px-3 py-2 text-sm" role="status">
          {notice}
        </p>
      ) : null}

      {pending > 0 ? (
        <p className="m-0 text-xs text-muted" role="status" data-testid="cart-pending">
          {pending} change{pending === 1 ? '' : 's'} saved on this device — syncing automatically.
        </p>
      ) : null}

      <div className="space-y-3">
        {cart.items.map((line) => {
          const linePending = isPendingLine(line);
          const busy = busyLine === line.line_id;
          return (
            <Card key={line.line_id} className="p-4" data-testid="cart-line">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="m-0 font-semibold">
                    {line.name}{' '}
                    {linePending ? (
                      <span className="rms-badge rms-badge--warn">pending</span>
                    ) : null}
                  </p>
                  {line.modifiers.length > 0 ? (
                    <p className="m-0 text-xs text-muted">
                      {line.modifiers.map((modifier) => modifier.name).join(' · ')}
                    </p>
                  ) : null}
                  {line.notes ? <p className="m-0 text-xs text-muted">“{line.notes}”</p> : null}
                </div>
                <p className="m-0 text-sm font-semibold">
                  {formatMoney(cartLineTotal(line), { currency: session.branch.currency })}
                </p>
              </div>
              <div className="mt-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    disabled={busy || linePending}
                    onClick={() => void changeQty(line, line.qty - 1)}
                    aria-label="Decrease quantity"
                  >
                    −
                  </Button>
                  <span className="w-6 text-center font-semibold" data-testid="cart-qty">
                    {line.qty}
                  </span>
                  <Button
                    variant="ghost"
                    disabled={busy || linePending}
                    onClick={() => void changeQty(line, line.qty + 1)}
                    aria-label="Increase quantity"
                  >
                    +
                  </Button>
                </div>
                <button
                  type="button"
                  className="text-xs text-muted underline"
                  disabled={busy || linePending}
                  onClick={() => void removeLine(line)}
                >
                  Remove
                </button>
              </div>
            </Card>
          );
        })}
      </div>

      <Card className="p-4">
        <p className="rms-label">Allergies (printed on the kitchen ticket)</p>
        <div className="flex flex-wrap gap-2">
          {ALLERGIES.map((allergy) => {
            const active = cart.filters.allergens.includes(allergy);
            return (
              <button
                key={allergy}
                type="button"
                className="rms-chip"
                aria-pressed={active}
                onClick={() => void toggleAllergen(allergy)}
              >
                {allergy}
              </button>
            );
          })}
        </div>
      </Card>

      <div className="flex items-center justify-between rounded-xl border border-line px-4 py-3">
        <span className="text-sm text-muted">Subtotal</span>
        <span className="text-lg font-semibold" data-testid="cart-subtotal">
          {formatMoney(cartSubtotal(cart.items), { currency: session.branch.currency })}
        </span>
      </div>
      <p className="m-0 text-xs text-muted">
        Tax and service charge are added by the restaurant at checkout.
      </p>

      {error ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {error}
          {soldOut ? ' Use “Back to menu” and refresh the selection.' : ''}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <Button
          size="lg"
          disabled={checkingOut}
          onClick={() => void placeOrder()}
          data-testid="place-order"
        >
          {checkingOut ? 'Sending…' : 'Place order'}
        </Button>
        <Button variant="ghost" onClick={onMenu}>
          Add more items
        </Button>
      </div>
    </div>
  );
}
