import { Badge, Button, Card, ErrorState, Field, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

interface Matrix {
  roles: Array<{ id: string; role: string; name: string; permissions: string[] }>;
  permissions: string[];
}

interface Integration {
  provider: string;
  kind: string;
  status: 'configured' | 'missing' | 'error';
  last_checked_at: string;
}

/** SCR-17 / UI-32: RBAC matrix, org settings and integration status. */
export function SettingsScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [settings, setSettings] = useState<Array<{ key: string; value: unknown }>>([]);
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('{}');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const matrixQuery = useQuery({
    queryKey: ['rbac'],
    queryFn: () => api.get<Matrix>('/a/rbac/roles'),
  });
  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<{ settings: Array<{ key: string; value: unknown }> }>('/a/settings'),
  });
  const integrationsQuery = useQuery({
    queryKey: ['integrations', branchId],
    queryFn: () =>
      api.get<{ integrations: Integration[] }>(`/a/integrations?branch_id=${branchId}`),
    enabled: Boolean(branchId),
  });

  useEffect(() => {
    if (matrixQuery.data) setMatrix(matrixQuery.data);
  }, [matrixQuery.data]);
  useEffect(() => {
    if (settingsQuery.data) setSettings(settingsQuery.data.settings);
  }, [settingsQuery.data]);

  if (matrixQuery.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (matrixQuery.isError || !matrix) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Settings unavailable." onRetry={() => void matrixQuery.refetch()} />
      </div>
    );
  }

  const toggle = (roleId: string, permission: string): void => {
    setMatrix((current) =>
      current
        ? {
            ...current,
            roles: current.roles.map((role) =>
              role.id !== roleId
                ? role
                : {
                    ...role,
                    permissions: role.permissions.includes(permission)
                      ? role.permissions.filter((value) => value !== permission)
                      : [...role.permissions, permission],
                  },
            ),
          }
        : current,
    );
  };

  const saveMatrix = async (): Promise<void> => {
    if (!matrix) return;
    setBusy(true);
    setMessage(null);
    try {
      for (const role of matrix.roles) {
        await api.put(`/a/rbac/roles/${role.id}/permissions`, {
          permissions: role.permissions,
        });
      }
      setMessage('Role permissions saved. Staff must sign in again to pick up changes.');
      await queryClient.invalidateQueries({ queryKey: ['rbac'] });
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const saveSetting = async (): Promise<void> => {
    if (!newKey.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const parsed: unknown = JSON.parse(newValue);
      await api.put(`/a/settings/${newKey.trim()}`, { value: parsed });
      setNewKey('');
      setNewValue('{}');
      setMessage('Setting saved.');
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
    } catch (caught) {
      setMessage(
        caught instanceof SyntaxError ? 'Setting value must be valid JSON.' : problemText(caught),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-shell space-y-6 pt-6">
      <header className="space-y-1">
        <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Settings</p>
        <h1 className="rms-display m-0 text-4xl">Access & integrations</h1>
        <p className="m-0 text-sm text-muted">
          Role permissions are enforced at the guard and at RLS. Integrations are read from this
          deployment&apos;s environment.
        </p>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">
            Role permission matrix
          </h2>
          <Button disabled={busy} onClick={() => void saveMatrix()}>
            {busy ? 'Saving.' : 'Save matrix'}
          </Button>
        </div>
        <div className="overflow-auto">
          <table className="admin-table text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 bg-[var(--rms-bg)]">Role</th>
                {matrix.permissions.map((permission) => (
                  <th key={permission} className="whitespace-nowrap">
                    {permission}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.roles.map((role) => (
                <tr key={role.id}>
                  <td className="sticky left-0 bg-[var(--rms-bg)] font-medium">{role.role}</td>
                  {matrix.permissions.map((permission) => (
                    <td key={permission} className="text-center">
                      <input
                        type="checkbox"
                        checked={role.permissions.includes(permission)}
                        onChange={() => toggle(role.id, permission)}
                        aria-label={`${role.role} ${permission}`}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-4">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Org settings</h2>
          {settings.length === 0 ? (
            <p className="m-0 text-sm text-muted">No settings stored yet.</p>
          ) : (
            <ul className="m-0 list-none space-y-2 p-0 text-sm">
              {settings.map((setting) => (
                <li key={setting.key}>
                  <p className="m-0 font-mono text-xs">{setting.key}</p>
                  <pre className="m-0 overflow-auto rounded bg-[var(--rms-bg)] p-2 text-xs">
                    {JSON.stringify(setting.value, null, 2)}
                  </pre>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Key">
              <input
                className="rms-input"
                value={newKey}
                maxLength={80}
                placeholder="receipt.footer"
                onChange={(event) => setNewKey(event.target.value)}
              />
            </Field>
            <Field label="Value (JSON)">
              <textarea
                className="rms-textarea"
                rows={3}
                value={newValue}
                onChange={(event) => setNewValue(event.target.value)}
              />
            </Field>
          </div>
          <Button disabled={busy || !newKey.trim()} onClick={() => void saveSetting()}>
            Save setting
          </Button>
        </Card>

        <Card className="space-y-3 p-4">
          <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Integrations</h2>
          {integrationsQuery.isPending ? <Skeleton lines={3} /> : null}
          <ul className="m-0 list-none space-y-2 p-0 text-sm">
            {integrationsQuery.data?.integrations.map((integration) => (
              <li key={integration.provider} className="flex items-center justify-between gap-2">
                <span>
                  <span className="font-medium">{integration.provider}</span>{' '}
                  <span className="text-xs text-muted">{integration.kind}</span>
                </span>
                <Badge
                  tone={
                    integration.status === 'configured'
                      ? 'ok'
                      : integration.status === 'error'
                        ? 'danger'
                        : 'warn'
                  }
                >
                  {integration.status}
                </Badge>
              </li>
            ))}
          </ul>
          <p className="m-0 text-xs text-muted">
            Missing providers stay on local fakes; see `.env.example` for the keys.
          </p>
        </Card>
      </div>
    </div>
  );
}
