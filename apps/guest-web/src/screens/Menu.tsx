import type { GuestBranchInfo, MenuItem, MenuResponse } from '@rms/shared-types';
import {
  Badge,
  Button,
  ErrorState,
  Skeleton,
  addMoney,
  formatMoney,
  pickI18n,
  problemText,
  t,
  useMirroredQuery,
} from '@rms/ui-kit';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../api.js';
import { useCartActions } from '../cart-sync.js';
import type { GuestSession } from '../session.js';

export function MenuScreen({
  session,
  locale,
  onOpenItem,
  onOpenCart,
  onVoice,
  cartCount,
}: {
  session: GuestSession;
  locale: 'en' | 'bn';
  onOpenItem: (id: string) => void;
  onOpenCart: () => void;
  onVoice: () => void;
  cartCount: number;
}): JSX.Element {
  // ADR-006 §1: the effective menu is mirrored so an offline reload still shows it.
  const menu = useMirroredQuery(`menu:${session.branch.id}`, {
    queryKey: ['menu', session.branch.id],
    queryFn: () => api.get<MenuResponse>('/g/menu'),
    staleTime: 60_000,
  });
  const info = useQuery({
    queryKey: ['branch-info', session.branch.id],
    queryFn: () => api.get<GuestBranchInfo>('/g/branch-info'),
    staleTime: 300_000,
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

  // Capture after the guard: narrowing is lost inside the category callback.
  const menuData = menu.data;
  const categories = [...menuData.categories].sort((a, b) => a.sort - b.sort);

  return (
    <div className="guest-shell space-y-6 pt-5">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="rms-display m-0 text-3xl">Menu</h1>
        <Badge tone="ok">v{menuData.menu_version}</Badge>
      </div>

      {info.data?.persona_name ? (
        <section className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3">
          <div className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-full border border-line bg-[var(--rms-surface)] text-lg">
            {info.data.persona_avatar_url ? (
              <img
                src={info.data.persona_avatar_url}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <span aria-hidden="true">{info.data.persona_name.slice(0, 1)}</span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="m-0 text-xs uppercase tracking-[0.2em] text-muted">
              {session.branch.name}
            </p>
            <p className="m-0 text-sm">
              <strong>{info.data.persona_name}</strong>{' '}
              {info.data.greeting ?? 'is ready to take your order.'}
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onVoice}>
              Talk to {info.data.persona_name}
            </Button>
            <Button
              onClick={() =>
                document.getElementById('menu-start')?.scrollIntoView({ behavior: 'smooth' })
              }
            >
              Tap to order
            </Button>
          </div>
        </section>
      ) : null}

      <div id="menu-start" className="space-y-6">
        {categories.map((category) => {
          const items = menuData.items.filter((item) => item.category_id === category.id);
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
      </div>

      {cartCount > 0 ? (
        <div className="cart-bar">
          <span className="text-sm font-semibold">
            {cartCount} item{cartCount === 1 ? '' : 's'}
          </span>
          <Button onClick={onOpenCart}>View order</Button>
        </div>
      ) : null}

      <WhileYouWait info={info.data} items={menuData.items} />
    </div>
  );
}

/** CUS-03 / SCR-01 extended panel: WiFi, rewards and a mini-game while waiting. */
function WhileYouWait({
  info,
  items,
}: {
  info: GuestBranchInfo | undefined;
  items: MenuItem[];
}): JSX.Element | null {
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [score, setScore] = useState({ correct: 0, total: 0 });
  const [copied, setCopied] = useState(false);

  const quiz = useMemo(() => {
    if (items.length < 4) return null;
    const seed = (round * 7 + 3) % items.length;
    const answer = items[seed];
    if (!answer) return null;
    const options = [answer, ...items.filter((item) => item.id !== answer.id).slice(0, 3)]
      .map((item) => ({ id: item.id, name: item.name }))
      .sort((a, b) => (a.name.en ?? '').localeCompare(b.name.en ?? ''));
    return { answer, options };
  }, [items, round]);

  if (!info && !quiz) return null;

  return (
    <section className="space-y-3 rounded-xl border border-line p-4">
      <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">While you wait</h2>

      {info?.wifi_ssid ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            WiFi <strong>{info.wifi_ssid}</strong>
            {info.wifi_password ? (
              <span className="text-muted"> · password {info.wifi_password}</span>
            ) : null}
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              if (!info.wifi_password) return;
              void navigator.clipboard?.writeText(info.wifi_password).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1_500);
              });
            }}
            disabled={!info.wifi_password}
          >
            {copied ? 'Copied' : 'Copy password'}
          </Button>
        </div>
      ) : (
        <p className="m-0 text-xs text-muted">Ask a waiter for the WiFi password.</p>
      )}

      {info?.rewards_note ? (
        <p className="m-0 text-sm">
          <span className="font-semibold">Rewards: </span>
          {info.rewards_note}
        </p>
      ) : null}

      {quiz && info?.games_enabled !== false ? (
        <div className="space-y-2 border-t border-line pt-3">
          <p className="m-0 text-sm font-semibold">
            Guess the dish ({score.correct}/{score.total} correct)
          </p>
          <p className="m-0 text-xs text-muted">Which one is on tonight&apos;s menu? Pick one.</p>
          <div className="grid grid-cols-2 gap-2">
            {quiz.options.map((option) => {
              const correct = option.id === quiz.answer.id;
              const chosen = picked === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  className={`rms-chip justify-center ${
                    picked && chosen
                      ? correct
                        ? '!border-[var(--rms-ok)]'
                        : '!border-[var(--rms-danger)]'
                      : ''
                  }`}
                  aria-pressed={chosen}
                  onClick={() => {
                    if (picked) return;
                    setPicked(option.id);
                    setScore((current) => ({
                      correct: current.correct + (correct ? 1 : 0),
                      total: current.total + 1,
                    }));
                  }}
                >
                  {option.name.en ?? option.name.bn ?? 'Dish'}
                </button>
              );
            })}
          </div>
          {picked ? (
            <Button
              variant="ghost"
              onClick={() => {
                setPicked(null);
                setRound((value) => value + 1);
              }}
            >
              Next dish
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actions = useCartActions(session.branch.id);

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
            disabled={missingRequired || busy}
            onClick={() => {
              const trimmedNotes = notes.trim();
              setBusy(true);
              setError(null);
              void actions
                .add(
                  {
                    menu_item_id: item.id,
                    qty,
                    modifier_ids: mods.map((modifier) => modifier.id),
                    ...(trimmedNotes ? { notes: trimmedNotes } : {}),
                  },
                  {
                    menu_item_id: item.id,
                    name: pickI18n(item.name, locale),
                    // The server snapshot folds modifiers into `unit_price`.
                    unit_price: addMoney(
                      item.price,
                      ...mods.map((modifier) => modifier.price_delta),
                    ),
                    qty,
                    modifiers: mods,
                    notes: trimmedNotes || null,
                  },
                )
                .then(onAdded)
                .catch((caught: unknown) => setError(problemText(caught)))
                .finally(() => setBusy(false));
            }}
          >
            {busy ? 'Adding…' : 'Add to order'}
          </Button>
        </div>
        {error ? (
          <p className="m-0 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
