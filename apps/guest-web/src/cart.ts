import { addMoney } from '@rms/ui-kit';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface CartModifier {
  id: string;
  name: string;
  price_delta: string;
}

export interface CartLine {
  menuItemId: string;
  name: string;
  unitPrice: string;
  qty: number;
  modifiers: CartModifier[];
  notes?: string;
}

interface CartState {
  lines: CartLine[];
  add: (line: CartLine) => void;
  setQty: (index: number, qty: number) => void;
  remove: (index: number) => void;
  clear: () => void;
}

export const useCart = create<CartState>()(
  persist(
    (set) => ({
      lines: [],
      add: (line) =>
        set((state) => {
          const signature = (candidate: CartLine): string =>
            `${candidate.menuItemId}|${candidate.modifiers
              .map((m) => m.id)
              .sort()
              .join(',')}|${candidate.notes ?? ''}`;
          const existing = state.lines.findIndex((item) => signature(item) === signature(line));
          if (existing === -1) return { lines: [...state.lines, line] };
          const lines = [...state.lines];
          const current = lines[existing];
          if (current) lines[existing] = { ...current, qty: current.qty + line.qty };
          return { lines };
        }),
      setQty: (index, qty) =>
        set((state) => ({
          lines:
            qty <= 0
              ? state.lines.filter((_, position) => position !== index)
              : state.lines.map((line, position) => (position === index ? { ...line, qty } : line)),
        })),
      remove: (index) => set((state) => ({ lines: state.lines.filter((_, p) => p !== index) })),
      clear: () => set({ lines: [] }),
    }),
    { name: 'rms.guest.cart' },
  ),
);

export function lineTotal(line: CartLine): string {
  const modifierDelta = addMoney(...line.modifiers.map((modifier) => modifier.price_delta));
  const withModifiers = addMoney(line.unitPrice, modifierDelta);
  const [whole = '0', fraction = ''] = withModifiers.split('.');
  const minor = Number(`${whole}${(fraction + '00').slice(0, 2)}`);
  const total = Math.round(minor * line.qty);
  return `${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}`;
}

export function cartSubtotal(lines: CartLine[]): string {
  return addMoney(...lines.map((line) => lineTotal(line)));
}
