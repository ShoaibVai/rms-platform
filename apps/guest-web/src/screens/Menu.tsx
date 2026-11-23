import type { MenuItem, MenuResponse } from '@rms/shared-types';
import { Badge, Button, ErrorState, Skeleton, formatMoney, pickI18n, t } from '@rms/ui-kit';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';
import { useCart, type CartLine } from '../cart.js';
import type { GuestSession } from '../session.js';

export function MenuScreen({
  session,
  locale,
  onOpenItem,
  onOpenCart,
  cartCount,
}: {
  session: GuestSession;
  locale: 'en' | 'bn';
  onOpenItem: (id: string) => void;
  onOpenCart: () => void;
  cartCount: number;
}): JSX.Element {
  const menu = useQuery({
    queryKey: ['menu', session.branch.id],
    queryFn: () => api.get<MenuResponse>('/g/menu'),
    staleTime: 60_000,
  });

  if (menu.isPending) {
    return (
      <div className="guest-shell space-y-4 pt-6">
        <Skeleton lines={4} />
        <Skeleton lines={3} />
      </div>
    );
  }

  if (menu.isError || !menu.data) {
    return (
      <div className="guest-shell pt-6">
        <ErrorState message="We could not load the menu." onRetry={() => void menu.refetch()} />
      </div>
    );
  }

  const categories = [...menu.data.categories].sort((a, b) => a.sort - b.sort);

  return (
    <div className="guest-shell space-y-6 pt-5">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="rms-display m-0 text-3xl">Menu</h1>
        <Badge tone="ok">v{menu.data.menu_version}</Badge>
      </div>

      {categories.map((category) => {
        const items = menu.data.items.filter((item) => item.category_id === category.id);
        if (items.length === 0) return null;
        return (
          <section key={category.id} className="space-y-3">
            <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">
              {pickI18n(category.name, locale)}
            </h2>
            <div className="menu-grid">
              {items.map((item) => (
                <DishTile
                  key={item.id}
                  item={item}
                  locale={locale}
                  currency={session.branch.currency}
                  onOpen={() => onOpenItem(item.id)}
                />
              ))}
            </div>
          </section>
        );
      })}

      {cartCount > 0 ? (
        <div className="cart-bar">
          <span className="text-sm font-semibold">
            {cartCount} item{cartCount === 1 ? '' : 's'}
          </span>
          <Button onClick={onOpenCart}>View order</Button>
        </div>
      ) : null}
    </div>
  );
}

function DishTile({
  item,
  locale,
  currency,
  onOpen,
}: {
  item: MenuItem;
  locale: 'en' | 'bn';
  currency: string;
  onOpen: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      className="dish"
      data-testid="dish"
      disabled={!item.is_available}
      onClick={onOpen}
      aria-label={`${pickI18n(item.name, locale)}${item.is_available ? '' : ' — sold out'}`}
    >
      <span className="text-[0.95rem] font-semibold leading-snug">
        {pickI18n(item.name, locale)}
      </span>
      <span className="text-xs text-muted line-clamp-2">{pickI18n(item.description, locale)}</span>
      <span className="mt-auto flex items-center justify-between gap-2 pt-2">
        <span className="text-sm font-semibold">{formatMoney(item.price, { currency })}</span>
        {item.is_available ? (
          <span className="text-xs text-accent">{t(locale, 'menu.add')} →</span>
        ) : (
          <Badge tone="danger">{t(locale, 'menu.soldout')}</Badge>
        )}
      </span>
    </button>
  );
}

export function ItemSheet({
  session,
  itemId,
  locale,
  onClose,
  onAdded,
}: {
  session: GuestSession;
  itemId: string;
  locale: 'en' | 'bn';
  onClose: () => void;
  onAdded: () => void;
}): JSX.Element {
  const detail = useQuery({
    queryKey: ['menu-item', itemId],
    queryFn: () =>
      api.get<{
        item: MenuItem;
        modifier_groups: Array<{
          id: string;
          name: Record<string, string>;
          min_select: number;
          max_select: number;
          is_required: boolean;
          modifiers: Array<{
            id: string;
            name: Record<string, string>;
            price_delta: string;
            is_default: boolean;
          }>;
        }>;
      }>(`/g/menu/items/${itemId}`),
  });

  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [qty, setQty] = useState(1);
  const [notes, setNotes] = useState('');
  const add = useCart((state) => state.add);

  if (detail.isPending) {
    return (
      <div className="sheet-backdrop" role="dialog" aria-modal="true">
        <div className="sheet space-y-3">
          <Skeleton lines={4} />
        </div>
      </div>
    );
  }

  if (detail.isError || !detail.data) {
    return (
      <div className="sheet-backdrop" role="dialog" aria-modal="true">
        <div className="sheet">
          <ErrorState message="This dish is no longer available." onRetry={onClose} />
        </div>
      </div>
    );
  }

  const { item, modifier_groups } = detail.data;
  const selectedIds = Object.values(selected).flat();
  const mods = modifier_groups.flatMap((group) =>
    group.modifiers
      .filter((modifier) => selectedIds.includes(modifier.id))
      .map((modifier) => ({
        id: modifier.id,
        name: pickI18n(modifier.name, locale),
        price_delta: modifier.price_delta,
      })),
  );

  const missingRequired = modifier_groups.some(
    (group) =>
      group.is_required && (selected[group.id]?.length ?? 0) < Math.max(1, group.min_select),
  );

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={pickI18n(item.name, locale)}
    >
      <div className="sheet space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="rms-display m-0 text-2xl">{pickI18n(item.name, locale)}</h2>
            <p className="m-0 mt-1 text-sm text-muted">{pickI18n(item.description, locale)}</p>
          </div>
          <button
            type="button"
            className="rms-btn rms-btn--ghost"
            onClick={onClose}
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <p className="m-0 text-lg font-semibold">
          {formatMoney(item.price, { currency: session.branch.currency })}
        </p>

        {item.allergens.length > 0 ? (
          <p className="m-0 text-xs text-muted">Contains: {item.allergens.join(', ')}</p>
        ) : null}

        {modifier_groups.map((group) => (
          <fieldset key={group.id} className="m-0 border-0 p-0">
            <legend className="rms-label">
              {pickI18n(group.name, locale)}
              {group.is_required ? ' · required' : ''}
            </legend>
            <div className="flex flex-wrap gap-2">
              {group.modifiers.map((modifier) => {
                const active = (selected[group.id] ?? []).includes(modifier.id);
                return (
                  <button
                    key={modifier.id}
                    type="button"
                    className="rms-chip"
                    aria-pressed={active}
                    onClick={() =>
                      setSelected((current) => {
                        const chosen = current[group.id] ?? [];
                        let next: string[];
                        if (active) {
                          next = chosen.filter((id) => id !== modifier.id);
                        } else if (group.max_select === 0 || chosen.length < group.max_select) {
                          next = [...chosen, modifier.id];
                        } else {
                          next = chosen;
                        }
                        return { ...current, [group.id]: next };
                      })
                    }
                  >
                    {pickI18n(modifier.name, locale)}
                    {modifier.price_delta !== '0.00' ? (
                      <span className="text-xs text-muted">
                        +{formatMoney(modifier.price_delta, { currency: session.branch.currency })}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}

        <label className="block">
          <span className="rms-label">Notes for the kitchen</span>
          <textarea
            className="rms-textarea"
            rows={2}
            maxLength={500}
            value={notes}
            placeholder="e.g. one without onion"
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              onClick={() => setQty((value) => Math.max(1, value - 1))}
              aria-label="Less"
            >
              −
            </Button>
            <span className="w-6 text-center text-lg font-semibold">{qty}</span>
            <Button variant="ghost" onClick={() => setQty((value) => value + 1)} aria-label="More">
              +
            </Button>
          </div>
          <Button
            size="lg"
            disabled={missingRequired}
            onClick={() => {
              add({
                menuItemId: item.id,
                name: pickI18n(item.name, locale),
                unitPrice: item.price,
                qty,
                modifiers: mods,
                ...(notes.trim() ? { notes: notes.trim() } : {}),
              } satisfies CartLine);
              onAdded();
            }}
          >
            Add to order
          </Button>
        </div>
      </div>
    </div>
  );
}
