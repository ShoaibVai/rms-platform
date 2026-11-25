import type { Cart, CartLine } from '@rms/shared-types';
import { addMoney, multiplyMoney } from '@rms/ui-kit';
import { create } from 'zustand';

/**
 * Guest cart state (ADR-006, ADR-013).
 *
 * The server cart *is* the cart: `GET /g/cart` is the only snapshot source and
 * every mutation returns the new snapshot. This module adds the two things the
 * server cannot give the UI synchronously:
 *
 *  1. an **optimistic overlay** for writes queued in the Dexie outbox while
 *     offline (UI-43: pending state is never hidden), and
 *  2. the money helpers for rendering lines.
 *
 * Overlay entries are keyed by the outbox `Idempotency-Key`, so a replay that the
 * server accepts or rejects removes exactly the row that produced it. There is no
 * second cart and no local source of truth.
 */

export interface PendingAdd {
  menu_item_id: string;
  name: string;
  unit_price: string;
  qty: number;
  modifiers: CartLine['modifiers'];
  notes: string | null;
}

export type CartOverlayOp =
  | { key: string; kind: 'add'; add: PendingAdd }
  | { key: string; kind: 'qty'; line_id: string; qty: number }
  | { key: string; kind: 'remove'; line_id: string }
  | { key: string; kind: 'filters'; allergens: string[] };

interface CartOverlayState {
  ops: CartOverlayOp[];
  push: (op: CartOverlayOp) => void;
  settle: (keys: string[]) => void;
  reset: () => void;
}

export const useCartOverlay = create<CartOverlayState>()((set) => ({
  ops: [],
  push: (op) => set((state) => ({ ops: [...state.ops, op] })),
  settle: (keys) =>
    set((state) => {
      if (keys.length === 0) return state;
      const dropped = new Set(keys);
      return { ops: state.ops.filter((op) => !dropped.has(op.key)) };
    }),
  reset: () => set({ ops: [] }),
}));

/** Optimistic line id prefix: it can never collide with a server uuid. */
export const PENDING_LINE_PREFIX = 'pending:';

export function isPendingLine(line: Pick<CartLine, 'line_id'>): boolean {
  return line.line_id.startsWith(PENDING_LINE_PREFIX);
}

/**
 * Line total. `unit_price` is the server's resolved snapshot: it already carries
 * the chosen modifier deltas (`CartService.addItem` stores `resolveForOrder`'s
 * unit price), so modifiers are display-only and must not be added again.
 */
export function cartLineTotal(line: Pick<CartLine, 'unit_price' | 'qty'>): string {
  return multiplyMoney(line.unit_price, line.qty);
}

export function cartSubtotal(lines: Array<Pick<CartLine, 'unit_price' | 'qty'>>): string {
  return addMoney(...lines.map(cartLineTotal));
}

/**
 * Fold queued writes onto the last server snapshot. Totals are recomputed from
 * the visible lines so the subtotal never lags the row the guest just tapped;
 * tax and service charge stay server-side and are added at checkout.
 */
export function applyCartOverlay(cart: Cart, ops: CartOverlayOp[]): Cart {
  if (ops.length === 0) return cart;

  let items: CartLine[] = [...cart.items];
  let allergens = cart.filters.allergens;

  for (const op of ops) {
    switch (op.kind) {
      case 'add':
        items = [
          ...items,
          {
            line_id: `${PENDING_LINE_PREFIX}${op.key}`,
            menu_item_id: op.add.menu_item_id,
            name: op.add.name,
            qty: op.add.qty,
            unit_price: op.add.unit_price,
            modifiers: op.add.modifiers,
            notes: op.add.notes,
          },
        ];
        break;
      case 'qty':
        items = items.map((line) =>
          line.line_id === op.line_id ? { ...line, qty: op.qty } : line,
        );
        break;
      case 'remove':
        items = items.filter((line) => line.line_id !== op.line_id);
        break;
      case 'filters':
        allergens = op.allergens;
        break;
    }
  }

  const subtotal = cartSubtotal(items);
  const discount = cart.totals.discount.startsWith('-')
    ? cart.totals.discount
    : `-${cart.totals.discount}`;

  return {
    ...cart,
    items,
    filters: { allergens },
    totals: {
      ...cart.totals,
      subtotal,
      total: addMoney(subtotal, cart.totals.tax, cart.totals.service_charge, discount),
    },
  };
}
