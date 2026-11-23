import type {
  AdminMenuItem,
  MenuResponse,
  MenuPublishResponse,
  PutBranchOverrideRequest,
} from '@rms/shared-types';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Field,
  Skeleton,
  formatMoney,
  pickI18n,
  problemText,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { useMemo, useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

const column = createColumnHelper<AdminMenuItem>();

export function MenuAdminScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<AdminMenuItem | null>(null);
  const [price, setPrice] = useState('');
  const [available, setAvailable] = useState(true);
  const [hidden, setHidden] = useState(false);
  const [count, setCount] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const items = useQuery({
    queryKey: ['admin-items'],
    queryFn: () => api.get<AdminMenuItem[]>('/a/menu/items'),
  });
  const menu = useQuery({
    queryKey: ['branch-menu', branchId],
    queryFn: () => api.get<MenuResponse>(`/a/branches/${branchId}/menu`),
    enabled: Boolean(branchId),
  });

  const effective = useMemo(
    () => new Map((menu.data?.items ?? []).map((item) => [item.id, item])),
    [menu.data],
  );

  const columns = useMemo(
    () => [
      column.accessor((row) => pickI18n(row.name_i18n, 'en'), {
        id: 'name',
        header: 'Item',
        cell: (info) => <span className="font-medium">{info.getValue()}</span>,
      }),
      column.accessor('prep_station', { header: 'Station' }),
      column.accessor((row) => formatMoney(row.base_price), {
        id: 'base',
        header: 'Base price',
      }),
      column.accessor((row) => formatMoney(effective.get(row.id)?.price ?? row.base_price), {
        id: 'live',
        header: 'Live price',
        cell: (info) => <span className="font-semibold">{info.getValue()}</span>,
      }),
      column.accessor((row) => ((effective.get(row.id)?.is_available ?? true) ? 'yes' : 'no'), {
        id: 'available',
        header: 'Available',
        cell: (info) =>
          info.getValue() === 'yes' ? (
            <Badge tone="ok">live</Badge>
          ) : (
            <Badge tone="danger">86’d</Badge>
          ),
      }),
      column.display({
        id: 'edit',
        header: '',
        cell: ({ row }) => (
          <Button
            variant="ghost"
            onClick={() => {
              const live = effective.get(row.original.id);
              setSelected(row.original);
              setPrice(live && live.price !== row.original.base_price ? live.price : '');
              setAvailable(live?.is_available ?? true);
              setHidden(false);
              setCount('');
              setMessage(null);
            }}
          >
            Edit
          </Button>
        ),
      }),
    ],
    [effective],
  );

  const table = useReactTable({
    data: items.data ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  if (items.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (items.isError || !items.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Menu unavailable." onRetry={() => void items.refetch()} />
      </div>
    );
  }

  const saveOverride = async (): Promise<void> => {
    if (!selected) return;
    const body: PutBranchOverrideRequest = {
      price_override: price.trim() === '' ? null : price.trim(),
      is_available: available,
      is_hidden: hidden,
      available_count: count.trim() === '' ? null : Number(count),
    };
    setMessage(null);
    try {
      await api.put(`/a/branches/${branchId}/overrides/${selected.id}`, body);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['branch-menu', branchId] }),
        queryClient.invalidateQueries({ queryKey: ['branches'] }),
      ]);
      setMessage(`Override saved for ${pickI18n(selected.name_i18n, 'en')}.`);
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  const publish = async (): Promise<void> => {
    setMessage(null);
    try {
      const result = await api.post<MenuPublishResponse>('/a/menu/publish', {
        branch_id: branchId,
      });
      await queryClient.invalidateQueries({ queryKey: ['branch-menu', branchId] });
      setMessage(`Published — menu v${result.menu_version}. Guests see it on their next sync.`);
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  return (
    <div className="admin-shell space-y-4 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="rms-display m-0 text-3xl">Menu</h1>
          <p className="m-0 text-sm text-muted">
            Org catalog with per-branch overrides. Menu version {menu.data?.menu_version ?? '…'}.
          </p>
        </div>
        <Button onClick={() => void publish()}>Publish menu</Button>
      </div>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <Card className="overflow-x-auto p-2">
        <table className="admin-table">
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header) => (
                  <th key={header.id}>
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {selected ? (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="m-0 font-semibold">{pickI18n(selected.name_i18n, 'en')}</h2>
            <Button variant="ghost" onClick={() => setSelected(null)}>
              Close
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Price override (empty = base)">
              <input
                className="rms-input"
                inputMode="decimal"
                placeholder={selected.base_price}
                value={price}
                onChange={(event) => setPrice(event.target.value)}
              />
            </Field>
            <Field label="Available count (empty = unlimited)">
              <input
                className="rms-input"
                inputMode="numeric"
                value={count}
                onChange={(event) => setCount(event.target.value)}
              />
            </Field>
            <div className="flex items-end gap-2">
              <button
                type="button"
                className="rms-chip"
                aria-pressed={available}
                onClick={() => setAvailable((v) => !v)}
              >
                {available ? 'Available' : '86’d'}
              </button>
              <button
                type="button"
                className="rms-chip"
                aria-pressed={hidden}
                onClick={() => setHidden((v) => !v)}
              >
                {hidden ? 'Hidden' : 'Visible'}
              </button>
            </div>
          </div>
          <Button onClick={() => void saveOverride()}>Save override</Button>
        </Card>
      ) : null}
    </div>
  );
}
