import type { CreateOrderResponse, CreateOrderRequest } from '@rms/shared-types';
import { ApiError, Button, Card, EmptyState, formatMoney, problemText } from '@rms/ui-kit';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, outbox } from '../api.js';
import { cartSubtotal, lineTotal, useCart } from '../cart.js';
import type { GuestSession } from '../session.js';

const ALLERGIES = ['peanuts', 'tree nuts', 'dairy', 'gluten', 'shellfish', 'egg'];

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
  const lines = useCart((state) => state.lines);
  const setQty = useCart((state) => state.setQty);
  const remove = useCart((state) => state.remove);
  const clear = useCart((state) => state.clear);
  const queryClient = useQueryClient();

  const [allergies, setAllergies] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [soldOut, setSoldOut] = useState(false);

  if (lines.length === 0) {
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

  const body: CreateOrderRequest = {
    items: lines.map((line) => ({
      menu_item_id: line.menuItemId,
      qty: line.qty,
      modifier_ids: line.modifiers.map((modifier) => modifier.id),
      ...(line.notes ? { notes: line.notes } : {}),
    })),
    allergy_flags: allergies,
  };

  const placeOrder = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setSoldOut(false);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      // ADR-006: queue locally, show the pending count, replay in order.
      await outbox.enqueue({ method: 'POST', path: '/g/orders', body, label: 'Place order' });
      clear();
      onQueued();
      setBusy(false);
      return;
    }

    try {
      const created = await api.post<CreateOrderResponse>('/g/orders', body);
      clear();
      await queryClient.invalidateQueries({ queryKey: ['order', created.order.id] });
      onOrder(created.order.id);
    } catch (caught) {
      if (caught instanceof ApiError && caught.isConflict) {
        setSoldOut(true);
        setError('An item just sold out. Please review your order.');
        await queryClient.invalidateQueries({ queryKey: ['menu'] });
      } else {
        setError(problemText(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="guest-shell space-y-5 pt-5">
      <h1 className="rms-display m-0 text-3xl">Your order</h1>

      <div className="space-y-3">
        {lines.map((line, index) => (
          <Card key={`${line.menuItemId}-${index}`} className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="m-0 font-semibold">{line.name}</p>
                {line.modifiers.length > 0 ? (
                  <p className="m-0 text-xs text-muted">
                    {line.modifiers.map((modifier) => modifier.name).join(' · ')}
                  </p>
                ) : null}
                {line.notes ? <p className="m-0 text-xs text-muted">“{line.notes}”</p> : null}
              </div>
              <p className="m-0 text-sm font-semibold">
                {formatMoney(lineTotal(line), { currency: session.branch.currency })}
              </p>
            </div>
            <div className="mt-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  onClick={() => setQty(index, line.qty - 1)}
                  aria-label="Decrease quantity"
                >
                  −
                </Button>
                <span className="w-6 text-center font-semibold" data-testid="cart-qty">
                  {line.qty}
                </span>
                <Button
                  variant="ghost"
                  onClick={() => setQty(index, line.qty + 1)}
                  aria-label="Increase quantity"
                >
                  +
                </Button>
              </div>
              <button
                type="button"
                className="text-xs text-muted underline"
                onClick={() => remove(index)}
              >
                Remove
              </button>
            </div>
          </Card>
        ))}
      </div>

      <Card className="p-4">
        <p className="rms-label">Allergies (printed on the kitchen ticket)</p>
        <div className="flex flex-wrap gap-2">
          {ALLERGIES.map((allergy) => {
            const active = allergies.includes(allergy);
            return (
              <button
                key={allergy}
                type="button"
                className="rms-chip"
                aria-pressed={active}
                onClick={() =>
                  setAllergies((current) =>
                    active ? current.filter((value) => value !== allergy) : [...current, allergy],
                  )
                }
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
          {formatMoney(cartSubtotal(lines), { currency: session.branch.currency })}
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
          disabled={busy}
          onClick={() => void placeOrder()}
          data-testid="place-order"
        >
          {busy ? 'Sending…' : 'Place order'}
        </Button>
        <Button variant="ghost" onClick={onMenu}>
          Add more items
        </Button>
      </div>
    </div>
  );
}
