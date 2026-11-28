import type { FloorResponse, FloorTable, MenuItem, MenuResponse } from '@rms/shared-types';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Skeleton,
  addMoney,
  createStaffOrderClient,
  formatMoney,
  multiplyMoney,
  pickI18n,
  problemText,
  useActiveBranch,
  useMirroredQuery,
  useOnline,
  type StaffCreateOrderBody,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, outbox } from '../api.js';
import type { StaffSession } from '../auth.js';

/**
 * OPS-01/05 — waiter order taking on a phone/tablet (SCR-03/04 staff mode).
 * The order is created through `/s/orders` (server-authoritative pricing) and then
 * fired with one tap so the kitchen sees it immediately.
 */

interface Modifier {
  id: string;
  name: Record<string, string>;
  price_delta: string;
  is_default: boolean;
}

interface ModifierGroup {
  id: string;
  name: Record<string, string>;
  min_select: number;
  max_select: number;
  is_required: boolean;
  modifiers: Modifier[];
}

interface MenuItemDetail {
  item: MenuItem;
  modifier_groups: ModifierGroup[];
}

interface DraftModifier {
  id: string;
  name: string;
  price_delta: string;
}

interface DraftLine {
  menuItemId: string;
  name: string;
  unitPrice: string;
  qty: number;
  modifiers: DraftModifier[];
  notes?: string;
}

const ALLERGIES = ['peanuts', 'tree nuts', 'dairy', 'gluten', 'shellfish', 'egg'];
const LOCALE = 'en' as const;
const staffOrders = createStaffOrderClient(api);

function lineTotal(line: DraftLine): string {
  const withModifiers = addMoney(
    line.unitPrice,
    ...line.modifiers.map((modifier) => modifier.price_delta),
  );
  return multiplyMoney(withModifiers, line.qty);
}

function signatureOf(line: DraftLine): string {
  return `${line.menuItemId}|${line.modifiers
    .map((modifier) => modifier.id)
    .sort()
    .join(',')}|${line.notes ?? ''}`;
}

export function OrderScreen({ session }: { session: StaffSession }): JSX.Element {
  const [branchId] = useActiveBranch(session.staff.branch_ids);
  const online = useOnline();
  const queryClient = useQueryClient();

  const [table, setTable] = useState<FloorTable | null>(null);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [allergies, setAllergies] = useState<string[]>([]);
  const [itemId, setItemId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [placed, setPlaced] = useState<{ order_no: string; total: string } | null>(null);
  /** Reused across retries so a network blip cannot create a duplicate order. */
  const [sendKey, setSendKey] = useState<string | null>(null);

  const floor = useMirroredQuery(`floor:${branchId}`, {
    queryKey: ['floor', branchId],
    queryFn: () => api.get<FloorResponse>(`/s/floor?branch_id=${branchId}`),
    enabled: Boolean(branchId) && !table,
  });
  const menu = useMirroredQuery(`staff-menu:${branchId}`, {
    queryKey: ['staff-menu', branchId],
    queryFn: () => api.get<MenuResponse>(`/a/branches/${branchId}/menu`),
    enabled: Boolean(branchId),
    staleTime: 30_000,
  });

  const total = useMemo(() => addMoney(...lines.map((line) => lineTotal(line))), [lines]);
  const count = lines.reduce((sum, line) => sum + line.qty, 0);

  const addLine = (line: DraftLine): void => {
    setSendKey(null);
    setLines((current) => {
      const signature = signatureOf(line);
      const index = current.findIndex((entry) => signatureOf(entry) === signature);
      if (index === -1) return [...current, line];
      return current.map((entry, position) =>
        position === index ? { ...entry, qty: entry.qty + line.qty } : entry,
      );
    });
    setItemId(null);
  };

  const setQty = (index: number, qty: number): void => {
    setSendKey(null);
    setLines((current) =>
      qty <= 0
        ? current.filter((_, position) => position !== index)
        : current.map((line, position) => (position === index ? { ...line, qty } : line)),
    );
  };

  const reset = (): void => {
    setLines([]);
    setAllergies([]);
    setMessage(null);
    setPlaced(null);
    setSendKey(null);
    setTable(null);
  };

  const send = async (): Promise<void> => {
    if (!table) {
      setMessage('Pick a table first.');
      return;
    }
    if (lines.length === 0) return;
    setBusy(true);
    setMessage(null);

    const body: StaffCreateOrderBody = {
      table_id: table.id,
      channel: 'waiter',
      items: lines.map((line) => ({
        menu_item_id: line.menuItemId,
        qty: line.qty,
        modifier_ids: line.modifiers.map((modifier) => modifier.id),
        ...(line.notes ? { notes: line.notes } : {}),
      })),
      allergy_flags: allergies,
    };

    // One key per draft: a retry after a timeout replays the same order instead
    // of creating a second one. Editing the draft clears it.
    const idempotencyKey = sendKey ?? crypto.randomUUID();
    if (!sendKey) setSendKey(idempotencyKey);

    try {
      if (!online) {
        // ADR-006: queue the create; App enqueues the fire once the server accepts it.
        await outbox.enqueue({
          method: 'POST',
          path: '/s/orders',
          body,
          label: `Order · table ${table.label}`,
          key: idempotencyKey,
        });
        setPlaced({ order_no: 'queued', total });
        setLines([]);
        setSendKey(null);
        setMessage('Offline - the order will be sent and fired when the connection returns.');
        return;
      }

      const created = await staffOrders.create(body, idempotencyKey);
      await staffOrders.fire(created.order.id, idempotencyKey);
      setPlaced({ order_no: created.order.order_no, total: created.order.total });
      setLines([]);
      setAllergies([]);
      setSendKey(null);
      await queryClient.invalidateQueries({ queryKey: ['floor', branchId] });
      await queryClient.invalidateQueries({ queryKey: ['tickets'] });
    } catch (caught) {
      // Keep `sendKey`: the next tap is a retry of this same submission.
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  if (placed) {
    return (
      <div className="staff-shell space-y-4 pt-6">
        <EmptyState
          title={`Order ${placed.order_no} sent`}
          hint={`${formatMoney(placed.total)} · the kitchen has it now.`}
          action={
            <div className="flex gap-2">
              <Button onClick={reset}>New order</Button>
            </div>
          }
        />
        {message ? (
          <p className="m-0 text-sm text-muted" role="status">
            {message}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="staff-shell space-y-5 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="m-0 text-[0.7rem] uppercase tracking-[0.25em] text-muted">Order taking</p>
          <h1 className="rms-display m-0 text-3xl">
            {table ? `Table ${table.label}` : 'Pick a table'}
          </h1>
        </div>
        {table ? (
          <Button variant="ghost" onClick={() => setTable(null)}>
            Change table
          </Button>
        ) : null}
      </div>

      {message ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {message}
        </p>
      ) : null}

      {!table ? (
        <TablePicker
          floor={floor.data}
          pending={floor.isPending}
          error={floor.isError}
          online={online}
          onRetry={() => void floor.refetch()}
          onPick={setTable}
        />
      ) : (
        <>
          <CartPanel
            lines={lines}
            total={total}
            count={count}
            allergies={allergies}
            onAllergies={(next) => {
              setSendKey(null);
              setAllergies(next);
            }}
            onQty={setQty}
            onSend={() => void send()}
            busy={busy}
            online={online}
          />

          {menu.isPending ? (
            <Skeleton lines={4} />
          ) : menu.isError || !menu.data ? (
            <ErrorState message="Menu unavailable." onRetry={() => void menu.refetch()} />
          ) : (
            <MenuBrowser menu={menu.data} onOpenItem={setItemId} />
          )}
        </>
      )}

      {itemId && branchId ? (
        <ItemSheet
          branchId={branchId}
          itemId={itemId}
          onClose={() => setItemId(null)}
          onAdd={addLine}
        />
      ) : null}
    </div>
  );
}

function TablePicker({
  floor,
  pending,
  error,
  online,
  onRetry,
  onPick,
}: {
  floor: FloorResponse | undefined;
  pending: boolean;
  error: boolean;
  online: boolean;
  onRetry: () => void;
  onPick: (table: FloorTable) => void;
}): JSX.Element {
  if (pending) return <Skeleton lines={4} />;
  if (error || !floor) return <ErrorState message="Floor plan unavailable." onRetry={onRetry} />;
  if (!online) {
    return (
      <EmptyState
        title="Offline"
        hint="The floor plan is cached after one online visit. Pick a table once the connection returns."
      />
    );
  }

  return (
    <div className="space-y-4">
      {floor.zones.map((zone) => (
        <section key={zone.id} className="space-y-2">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">{zone.name}</h2>
          <div className="table-grid">
            {zone.tables.map((entry) => {
              const selectable = entry.status === 'available' || entry.status === 'occupied';
              return (
                <button
                  key={entry.id}
                  type="button"
                  className="table-card"
                  data-status={entry.status}
                  disabled={!selectable}
                  onClick={() => onPick(entry)}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="rms-display text-lg">{entry.label}</span>
                    <span className="text-xs text-muted">{entry.seats}p</span>
                  </span>
                  <span className="text-xs uppercase tracking-wide">{entry.status}</span>
                  {entry.open_order_id ? (
                    <span className="text-[0.7rem] text-accent">order open</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function MenuBrowser({
  menu,
  onOpenItem,
}: {
  menu: MenuResponse;
  onOpenItem: (id: string) => void;
}): JSX.Element {
  const categories = [...menu.categories].sort((a, b) => a.sort - b.sort);
  return (
    <div className="space-y-5 pb-24">
      {categories.map((category) => {
        const items = menu.items.filter((item) => item.category_id === category.id);
        if (items.length === 0) return null;
        return (
          <section key={category.id} className="space-y-2">
            <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">
              {pickI18n(category.name, LOCALE)}
            </h2>
            <div className="menu-grid">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="dish"
                  disabled={!item.is_available}
                  onClick={() => onOpenItem(item.id)}
                  aria-label={`${pickI18n(item.name, LOCALE)}${item.is_available ? '' : ' - sold out'}`}
                >
                  <span className="text-[0.95rem] font-semibold leading-snug">
                    {pickI18n(item.name, LOCALE)}
                  </span>
                  <span className="text-xs text-muted line-clamp-2">
                    {pickI18n(item.description, LOCALE)}
                  </span>
                  <span className="mt-auto flex items-center justify-between gap-2 pt-2">
                    <span className="text-sm font-semibold">{formatMoney(item.price)}</span>
                    {item.is_available ? (
                      <span className="text-xs text-accent">add</span>
                    ) : (
                      <Badge tone="danger">sold out</Badge>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function CartPanel({
  lines,
  total,
  count,
  allergies,
  onAllergies,
  onQty,
  onSend,
  busy,
  online,
}: {
  lines: DraftLine[];
  total: string;
  count: number;
  allergies: string[];
  onAllergies: (value: string[]) => void;
  onQty: (index: number, qty: number) => void;
  onSend: () => void;
  busy: boolean;
  online: boolean;
}): JSX.Element {
  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center justify-between">
        <p className="m-0 font-semibold">Current order</p>
        <Badge tone={count > 0 ? 'ok' : 'neutral'}>
          {count} item{count === 1 ? '' : 's'}
        </Badge>
      </div>

      {lines.length === 0 ? (
        <p className="m-0 text-sm text-muted">Tap a dish below to start the order.</p>
      ) : (
        <ul className="m-0 list-none space-y-2 p-0">
          {lines.map((line, index) => (
            <li
              key={`${line.menuItemId}-${index}`}
              className="flex items-start justify-between gap-2"
            >
              <div className="min-w-0">
                <p className="m-0 text-sm font-semibold">{line.name}</p>
                {line.modifiers.length > 0 ? (
                  <p className="m-0 text-xs text-muted">
                    {line.modifiers.map((modifier) => modifier.name).join(' · ')}
                  </p>
                ) : null}
                {line.notes ? <p className="m-0 text-xs text-muted">"{line.notes}"</p> : null}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  onClick={() => onQty(index, line.qty - 1)}
                  aria-label="Less"
                >
                  -
                </Button>
                <span className="w-5 text-center text-sm font-semibold">{line.qty}</span>
                <Button
                  variant="ghost"
                  onClick={() => onQty(index, line.qty + 1)}
                  aria-label="More"
                >
                  +
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div>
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
                  onAllergies(
                    active
                      ? allergies.filter((value) => value !== allergy)
                      : [...allergies, allergy],
                  )
                }
              >
                {allergy}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-line pt-3">
        <span className="text-sm text-muted">Total</span>
        <span className="text-lg font-semibold">{formatMoney(total)}</span>
      </div>
      <Button size="lg" disabled={busy || lines.length === 0} onClick={onSend}>
        {busy ? 'Sending.' : online ? 'Send to kitchen' : 'Queue order'}
      </Button>
    </Card>
  );
}

function ItemSheet({
  branchId,
  itemId,
  onClose,
  onAdd,
}: {
  branchId: string;
  itemId: string;
  onClose: () => void;
  onAdd: (line: DraftLine) => void;
}): JSX.Element {
  const detail = useQuery({
    queryKey: ['staff-menu-item', branchId, itemId],
    queryFn: () => api.get<MenuItemDetail>(`/a/branches/${branchId}/menu/items/${itemId}`),
  });

  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [qty, setQty] = useState(1);
  const [notes, setNotes] = useState('');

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
  const modifiers = modifier_groups.flatMap((group) =>
    group.modifiers
      .filter((modifier) => selectedIds.includes(modifier.id))
      .map((modifier) => ({
        id: modifier.id,
        name: pickI18n(modifier.name, LOCALE),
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
      aria-label={pickI18n(item.name, LOCALE)}
    >
      <div className="sheet space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="rms-display m-0 text-2xl">{pickI18n(item.name, LOCALE)}</h2>
            <p className="m-0 mt-1 text-sm text-muted">{pickI18n(item.description, LOCALE)}</p>
          </div>
          <Button variant="ghost" onClick={onClose} aria-label="Close">
            Close
          </Button>
        </div>

        <p className="m-0 text-lg font-semibold">{formatMoney(item.price)}</p>
        {item.allergens.length > 0 ? (
          <p className="m-0 text-xs text-muted">Contains: {item.allergens.join(', ')}</p>
        ) : null}

        {modifier_groups.map((group) => (
          <fieldset key={group.id} className="m-0 border-0 p-0">
            <legend className="rms-label">
              {pickI18n(group.name, LOCALE)}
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
                    {pickI18n(modifier.name, LOCALE)}
                    {modifier.price_delta !== '0.00' ? (
                      <span className="text-xs text-muted">
                        +{formatMoney(modifier.price_delta)}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}

        <Field label="Notes for the kitchen">
          <textarea
            className="rms-textarea"
            rows={2}
            maxLength={500}
            value={notes}
            placeholder="e.g. no onion, extra spicy"
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => setQty((value) => Math.max(1, value - 1))}>
              -
            </Button>
            <span className="w-6 text-center text-lg font-semibold">{qty}</span>
            <Button variant="ghost" onClick={() => setQty((value) => value + 1)}>
              +
            </Button>
          </div>
          <Button
            size="lg"
            disabled={missingRequired}
            onClick={() => {
              onAdd({
                menuItemId: item.id,
                name: pickI18n(item.name, LOCALE),
                unitPrice: item.price,
                qty,
                modifiers,
                ...(notes.trim() ? { notes: notes.trim() } : {}),
              });
            }}
          >
            Add to order
          </Button>
        </div>
      </div>
    </div>
  );
}
