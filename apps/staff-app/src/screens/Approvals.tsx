import type { Approval } from '@rms/shared-types';
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';

export function ApprovalsScreen(): JSX.Element {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);

  const approvals = useQuery({
    queryKey: ['approvals'],
    queryFn: () => api.get<Approval[]>('/s/approvals'),
    refetchInterval: 30_000,
  });

  const decide = async (approval: Approval, decision: 'approve' | 'reject'): Promise<void> => {
    setMessage(null);
    try {
      await api.post(`/s/approvals/${approval.id}/decide`, { decision });
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
      setMessage(`${approval.action.replaceAll('_', ' ')} ${decision}d.`);
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  if (approvals.isPending) {
    return (
      <div className="staff-shell space-y-4 pt-6">
        <Skeleton lines={3} />
      </div>
    );
  }
  if (approvals.isError || !approvals.data) {
    return (
      <div className="staff-shell pt-6">
        <ErrorState message="Approvals unavailable." onRetry={() => void approvals.refetch()} />
      </div>
    );
  }

  return (
    <div className="staff-shell space-y-4 pt-4">
      <h1 className="rms-display m-0 text-3xl">Approvals</h1>
      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      {approvals.data.length === 0 ? (
        <EmptyState
          title="Nothing waiting"
          hint="Voids and comps that need a manager will appear here."
        />
      ) : (
        <div className="space-y-3">
          {approvals.data.map((approval) => (
            <Card key={approval.id} className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="m-0 font-semibold">{approval.action.replaceAll('_', ' ')}</p>
                  <p className="m-0 text-xs text-muted">
                    order {approval.order_id.slice(0, 8)} ·{' '}
                    {new Date(approval.created_at).toLocaleTimeString()}
                  </p>
                  {typeof approval.payload['reason'] === 'string' ? (
                    <p className="m-0 text-sm">“{approval.payload['reason']}”</p>
                  ) : null}
                </div>
                <Badge tone="warn">{approval.status}</Badge>
              </div>
              <div className="flex gap-2">
                <Button onClick={() => void decide(approval, 'approve')}>Approve</Button>
                <Button variant="danger" onClick={() => void decide(approval, 'reject')}>
                  Reject
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
