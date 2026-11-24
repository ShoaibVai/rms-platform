import type { FloorResponse } from '@rms/shared-types';
import { Badge, Button, Card, ErrorState, Field, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

/**
 * MGT-04 / SCR-12 / UI-30: drag-and-drop floor plan editor. Positions are grid
 * cells (x, y) persisted through `PUT /a/branches/{id}/floor`.
 */

type Shape = 'square' | 'round' | 'rect';

interface EditorTable {
  key: string;
  id?: string;
  label: string;
  seats: number;
  shape: Shape;
  x: number;
  y: number;
}

interface EditorZone {
  key: string;
  id?: string;
  name: string;
  sort: number;
  tables: EditorTable[];
}

const CELL = 76;

function newKey(): string {
  return crypto.randomUUID();
}

function toEditor(floor: FloorResponse): EditorZone[] {
  return floor.zones.map((zone, index) => ({
    key: zone.id,
    id: zone.id,
    name: zone.name,
    sort: zone.sort ?? index,
    tables: zone.tables.map((table) => ({
      key: table.id,
      id: table.id,
      label: table.label,
      seats: table.seats,
      shape: table.shape,
      x: table.x,
      y: table.y,
    })),
  }));
}

export function FloorPlanScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [zones, setZones] = useState<EditorZone[]>([]);
  const [selected, setSelected] = useState<{ zone: string; table: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const drag = useRef<{
    zone: string;
    table: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const floor = useQuery({
    queryKey: ['floor', branchId],
    queryFn: () => api.get<FloorResponse>(`/s/floor?branch_id=${branchId}`),
    enabled: Boolean(branchId),
  });

  useEffect(() => {
    if (floor.data) setZones(toEditor(floor.data));
  }, [floor.data]);

  const selectedTable = useMemo(() => {
    if (!selected) return null;
    const zone = zones.find((entry) => entry.key === selected.zone);
    return zone?.tables.find((table) => table.key === selected.table) ?? null;
  }, [selected, zones]);

  if (floor.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (floor.isError) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Floor plan unavailable." onRetry={() => void floor.refetch()} />
      </div>
    );
  }

  const patchTable = (zoneKey: string, tableKey: string, patch: Partial<EditorTable>): void => {
    setZones((current) =>
      current.map((zone) =>
        zone.key !== zoneKey
          ? zone
          : {
              ...zone,
              tables: zone.tables.map((table) =>
                table.key === tableKey ? { ...table, ...patch } : table,
              ),
            },
      ),
    );
  };

  const addZone = (): void => {
    setZones((current) => [
      ...current,
      { key: newKey(), name: `Zone ${current.length + 1}`, sort: current.length, tables: [] },
    ]);
  };

  const addTable = (zoneKey: string): void => {
    setZones((current) =>
      current.map((zone) => {
        if (zone.key !== zoneKey) return zone;
        const maxY = zone.tables.reduce((max, table) => Math.max(max, table.y), -1);
        return {
          ...zone,
          tables: [
            ...zone.tables,
            {
              key: newKey(),
              label: `T${zone.tables.length + 1}`,
              seats: 2,
              shape: 'square',
              x: 0,
              y: maxY + 1,
            },
          ],
        };
      }),
    );
  };

  const removeZone = (zoneKey: string): void => {
    setZones((current) => current.filter((zone) => zone.key !== zoneKey));
    setSelected(null);
  };

  const removeTable = (zoneKey: string, tableKey: string): void => {
    setZones((current) =>
      current.map((zone) =>
        zone.key !== zoneKey
          ? zone
          : { ...zone, tables: zone.tables.filter((table) => table.key !== tableKey) },
      ),
    );
    setSelected(null);
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const body = {
        zones: zones.map((zone, index) => ({
          ...(zone.id ? { id: zone.id } : {}),
          name: zone.name.trim() || `Zone ${index + 1}`,
          sort: index,
          tables: zone.tables.map((table) => ({
            ...(table.id ? { id: table.id } : {}),
            label: table.label.trim(),
            seats: table.seats,
            shape: table.shape,
            x: table.x,
            y: table.y,
          })),
        })),
      };
      await api.put(`/a/branches/${branchId}/floor`, body);
      await queryClient.invalidateQueries({ queryKey: ['floor', branchId] });
      setMessage('Floor plan saved.');
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-shell space-y-5 pt-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Floor plan</p>
          <h1 className="rms-display m-0 text-4xl">Tables & zones</h1>
          <p className="m-0 text-sm text-muted">
            Drag tables on the grid. Removing a table is blocked while an order or reservation is
            open.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={addZone}>
            Add zone
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving.' : 'Save plan'}
          </Button>
        </div>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <div className="space-y-4">
        {zones.map((zone) => (
          <Card key={zone.key} className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="rms-input max-w-[14rem]"
                value={zone.name}
                aria-label="Zone name"
                onChange={(event) =>
                  setZones((current) =>
                    current.map((entry) =>
                      entry.key === zone.key ? { ...entry, name: event.target.value } : entry,
                    ),
                  )
                }
              />
              <Badge>{zone.tables.length} tables</Badge>
              <Button variant="ghost" onClick={() => addTable(zone.key)}>
                Add table
              </Button>
              <Button variant="danger" onClick={() => removeZone(zone.key)}>
                Remove zone
              </Button>
            </div>

            <div
              className="relative overflow-auto rounded-xl border border-line bg-[var(--rms-bg)]"
              style={{
                height: Math.max(2, ...zone.tables.map((table) => table.y + 2)) * CELL,
              }}
              onPointerMove={(event) => {
                const active = drag.current;
                if (!active || active.zone !== zone.key) return;
                const dx = Math.round((event.clientX - active.startX) / CELL);
                const dy = Math.round((event.clientY - active.startY) / CELL);
                patchTable(active.zone, active.table, {
                  x: Math.max(0, active.origX + dx),
                  y: Math.max(0, active.origY + dy),
                });
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
              onPointerLeave={() => {
                drag.current = null;
              }}
            >
              {zone.tables.map((table) => (
                <button
                  key={table.key}
                  type="button"
                  className={`absolute flex flex-col items-center justify-center border text-xs ${
                    selected?.table === table.key
                      ? 'border-accent shadow'
                      : 'border-line bg-[var(--rms-surface)]'
                  } ${table.shape === 'round' ? 'rounded-full' : 'rounded-xl'} ${
                    table.shape === 'rect' ? 'w-28' : 'w-16'
                  }`}
                  style={{
                    left: table.x * CELL + 6,
                    top: table.y * CELL + 6,
                    height: 64,
                  }}
                  onPointerDown={(event) => {
                    drag.current = {
                      zone: zone.key,
                      table: table.key,
                      startX: event.clientX,
                      startY: event.clientY,
                      origX: table.x,
                      origY: table.y,
                    };
                    setSelected({ zone: zone.key, table: table.key });
                  }}
                >
                  <span className="rms-display text-sm">{table.label}</span>
                  <span className="text-muted">{table.seats}p</span>
                </button>
              ))}
            </div>
          </Card>
        ))}
      </div>

      {selectedTable && selected ? (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between">
            <p className="m-0 font-semibold">Table {selectedTable.label}</p>
            <Button variant="danger" onClick={() => removeTable(selected.zone, selectedTable.key)}>
              Remove table
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Label">
              <input
                className="rms-input"
                value={selectedTable.label}
                maxLength={40}
                onChange={(event) =>
                  patchTable(selected.zone, selectedTable.key, { label: event.target.value })
                }
              />
            </Field>
            <Field label="Seats">
              <input
                className="rms-input"
                type="number"
                min={1}
                value={selectedTable.seats}
                onChange={(event) =>
                  patchTable(selected.zone, selectedTable.key, {
                    seats: Math.max(1, Number(event.target.value) || 1),
                  })
                }
              />
            </Field>
            <Field label="Shape">
              <select
                className="rms-select"
                value={selectedTable.shape}
                onChange={(event) =>
                  patchTable(selected.zone, selectedTable.key, {
                    shape: event.target.value as Shape,
                  })
                }
              >
                <option value="square">Square</option>
                <option value="round">Round</option>
                <option value="rect">Rectangle</option>
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="X">
                <input
                  className="rms-input"
                  type="number"
                  min={0}
                  value={selectedTable.x}
                  onChange={(event) =>
                    patchTable(selected.zone, selectedTable.key, {
                      x: Math.max(0, Number(event.target.value) || 0),
                    })
                  }
                />
              </Field>
              <Field label="Y">
                <input
                  className="rms-input"
                  type="number"
                  min={0}
                  value={selectedTable.y}
                  onChange={(event) =>
                    patchTable(selected.zone, selectedTable.key, {
                      y: Math.max(0, Number(event.target.value) || 0),
                    })
                  }
                />
              </Field>
            </div>
          </div>
        </Card>
      ) : (
        <p className="m-0 text-xs text-muted">Select a table to edit its label, seats and shape.</p>
      )}
    </div>
  );
}
