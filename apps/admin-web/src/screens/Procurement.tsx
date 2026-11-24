import {
  Badge,
  Button,
  Card,
  ErrorState,
  Field,
  Skeleton,
  formatMoney,
  problemText,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

interface Supplier {
  id: string;
  name: string;
  contact: { name?: string | null; phone?: string | null } | null;
}
interface Ingredient {
  id: string;
  name: string;
  unit: string;
  cost_per_unit: string;
}
interface PurchaseOrder {
  id: string;
  supplier_id: string;
  supplier_name: string;
  status: string;
  total: string;
  created_at: string;
  received_at: string | null;
  items: Array<{
    ingredient_id: string;
    name: string;
    unit: string;
    qty_ordered: string;
    qty_received: string;
    unit_cost: string;
  }>;
}

interface DraftLine {
  ingredient_id: string;
  qty: string;
  cost: string;
}

/** MGT-08 / SCR-13: suppliers, purchase orders and goods receipts. */
export function ProcurementScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [supplierName, setSupplierName] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([{ ingredient_id: '', qty: '', cost: '' }]);
  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null);
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const suppliers = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => api.get<{ suppliers: Supplier[] }>('/a/suppliers'),
  });
  const ingredients = useQuery({
    queryKey: ['recipe-ingredients'],
    queryFn: () => api.get<{ ingredients: Ingredient[] }>('/a/recipes/ingredients'),
  });
  const orders = useQuery({
    queryKey: ['purchase-orders', branchId],
    queryFn: () =>
      api.get<{ purchase_orders: PurchaseOrder[] }>(`/a/branches/${branchId}/purchase-orders`),
    enabled: Boolean(branchId),
  });

  if (orders.isPending || suppliers.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (orders.isError || !orders.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Purchasing unavailable." onRetry={() => void orders.refetch()} />
      </div>
    );
  }

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['purchase-orders', branchId] });
    await queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    await queryClient.invalidateQueries({ queryKey: ['inventory', branchId] });
  };

  const addSupplier = async (): Promise<void> => {
    if (!supplierName.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.post('/a/suppliers', { name: supplierName.trim() });
      setSupplierName('');
      setMessage('Supplier added.');
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const createOrder = async (): Promise<void> => {
    if (!supplierId) {
      setMessage('Choose a supplier.');
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/a/branches/${branchId}/purchase-orders`, {
        supplier_id: supplierId,
        items: lines
          .filter((line) => line.ingredient_id && line.qty)
          .map((line) => ({
            ingredient_id: line.ingredient_id,
            qty_ordered: line.qty,
            unit_cost: line.cost || '0.0000',
          })),
      });
      setLines([{ ingredient_id: '', qty: '', cost: '' }]);
      setMessage('Purchase order created.');
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const receive = async (): Promise<void> => {
    if (!receiving) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/a/branches/${branchId}/purchase-orders/${receiving.id}/receive`, {
        items: receiving.items.map((item) => ({
          ingredient_id: item.ingredient_id,
          qty_received: receiveQty[item.ingredient_id] ?? item.qty_ordered,
        })),
      });
      setReceiving(null);
      setReceiveQty({});
      setMessage('Goods received; stock updated.');
      await refresh();
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-shell space-y-5 pt-6">
      <header className="space-y-1">
        <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Procurement</p>
        <h1 className="rms-display m-0 text-4xl">Purchasing</h1>
        <p className="m-0 text-sm text-muted">
          Suppliers, purchase orders and goods receipts. Receiving writes stock movements.
        </p>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-4">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Suppliers</h2>
          <ul className="m-0 list-none space-y-1 p-0 text-sm">
            {suppliers.data?.suppliers.map((supplier) => (
              <li key={supplier.id} className="flex justify-between gap-2">
                <span>{supplier.name}</span>
                <span className="text-xs text-muted">
                  {supplier.contact?.phone ?? supplier.contact?.name ?? ''}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="New supplier">
                <input
                  className="rms-input"
                  value={supplierName}
                  maxLength={120}
                  onChange={(event) => setSupplierName(event.target.value)}
                />
              </Field>
            </div>
            <Button disabled={busy} onClick={() => void addSupplier()}>
              Add
            </Button>
          </div>
        </Card>

        <Card className="space-y-3 p-4">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">New purchase order</h2>
          <Field label="Supplier">
            <select
              className="rms-select"
              value={supplierId}
              onChange={(event) => setSupplierId(event.target.value)}
            >
              <option value="">Choose…</option>
              {suppliers.data?.suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.name}
                </option>
              ))}
            </select>
          </Field>
          {lines.map((line, index) => (
            <div key={index} className="flex items-end gap-2">
              <select
                className="rms-select flex-1"
                value={line.ingredient_id}
                onChange={(event) =>
                  setLines((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, ingredient_id: event.target.value } : entry,
                    ),
                  )
                }
              >
                <option value="">Ingredient…</option>
                {ingredients.data?.ingredients.map((ingredient) => (
                  <option key={ingredient.id} value={ingredient.id}>
                    {ingredient.name} ({ingredient.unit})
                  </option>
                ))}
              </select>
              <input
                className="rms-input w-20"
                placeholder="qty"
                value={line.qty}
                onChange={(event) =>
                  setLines((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, qty: event.target.value } : entry,
                    ),
                  )
                }
              />
              <input
                className="rms-input w-24"
                placeholder="unit cost"
                value={line.cost}
                onChange={(event) =>
                  setLines((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, cost: event.target.value } : entry,
                    ),
                  )
                }
              />
              <Button
                variant="danger"
                onClick={() =>
                  setLines((current) => current.filter((_, position) => position !== index))
                }
              >
                x
              </Button>
            </div>
          ))}
          <div className="flex gap-2">
            <Button
              variant="ghost"
              onClick={() =>
                setLines((current) => [...current, { ingredient_id: '', qty: '', cost: '' }])
              }
            >
              Add line
            </Button>
            <Button disabled={busy} onClick={() => void createOrder()}>
              Create PO
            </Button>
          </div>
        </Card>
      </div>

      <div className="space-y-3">
        {orders.data.purchase_orders.map((order) => (
          <Card key={order.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="m-0 font-semibold">
                  {order.supplier_name} · {formatMoney(order.total)}
                </p>
                <p className="m-0 text-xs text-muted">
                  {new Date(order.created_at).toLocaleString()} · {order.items.length} lines
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={order.status === 'received' ? 'ok' : 'warn'}>{order.status}</Badge>
                {order.status === 'sent' || order.status === 'draft' ? (
                  <Button
                    onClick={() => {
                      setReceiving(order);
                      setReceiveQty(
                        Object.fromEntries(
                          order.items.map((item) => [item.ingredient_id, item.qty_ordered]),
                        ),
                      );
                    }}
                  >
                    Receive
                  </Button>
                ) : null}
              </div>
            </div>
            <ul className="m-0 list-none space-y-1 p-0 text-xs text-muted">
              {order.items.map((item) => (
                <li key={item.ingredient_id}>
                  {item.name}: {item.qty_received}/{item.qty_ordered} {item.unit} · @
                  {formatMoney(item.unit_cost)}
                </li>
              ))}
            </ul>

            {receiving?.id === order.id ? (
              <div className="space-y-2 border-t border-line pt-2">
                <p className="m-0 text-sm font-medium">Receive quantities</p>
                {order.items.map((item) => (
                  <div key={item.ingredient_id} className="flex items-center gap-2 text-sm">
                    <span className="flex-1">
                      {item.name} ({item.unit})
                    </span>
                    <input
                      className="rms-input w-24"
                      value={receiveQty[item.ingredient_id] ?? ''}
                      onChange={(event) =>
                        setReceiveQty((current) => ({
                          ...current,
                          [item.ingredient_id]: event.target.value,
                        }))
                      }
                    />
                  </div>
                ))}
                <div className="flex gap-2">
                  <Button disabled={busy} onClick={() => void receive()}>
                    Confirm receipt
                  </Button>
                  <Button variant="ghost" onClick={() => setReceiving(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>
        ))}
      </div>
    </div>
  );
}
