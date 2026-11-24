import type {
  PendingQrPayment,
  PendingQrPaymentsResponse,
  QrPaymentDecisionResponse,
} from '@rms/shared-types';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Skeleton,
  formatMoney,
  problemText,
  useOnline,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';

/**
 * A.2 (CUS-04): no gateway. A guest scans the restaurant's QR, says "I paid",
 * and a waiter verifies the banking app before the order closes.
 */
export function PaymentsScreen(): JSX.Element {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const pending = useQuery({
    queryKey: ['pending-payments'],
    queryFn: () => api.get<PendingQrPaymentsResponse>('/s/payments/pending'),
    refetchInterval: online ? 10_000 : false,
  });

  const decide = async (
    payment: PendingQrPayment,
    decision: 'confirm' | 'reject',
  ): Promise<void> => {
    setBusy(payment.payment_id);
    setMessage(null);
    try {
      const result = await api.post<QrPaymentDecisionResponse>(
        `/s/payments/${payment.payment_id}/decide`,
        { decision },
      );
      setMessage(
        decision === 'confirm'
          ? `Confirmed ${formatMoney(payment.amount)}${
              result.order_closed ? ' - order closed.' : '.'
            }`
          : 'Claim rejected. The guest can try again.',
      );
      await queryClient.invalidateQueries({ queryKey: ['pending-payments'] });
      await queryClient.invalidateQueries({ queryKey: ['floor'] });
      await queryClient.invalidateQueries({ queryKey: ['tickets'] });
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(null);
    }
  };

  if (pending.isPending) {
    return (
      <div className="staff-shell space-y-4 pt-6">
        <Skeleton lines={3} />
      </div>
    );
  }
  if (pending.isError || !pending.data) {
    return (
      <div className="staff-shell pt-6">
        <ErrorState message="Payment claims unavailable." onRetry={() => void pending.refetch()} />
      </div>
    );
  }

  return (
    <div className="staff-shell space-y-4 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="m-0 text-[0.7rem] uppercase tracking-[0.25em] text-muted">Payments</p>
          <h1 className="rms-display m-0 text-3xl">QR claims</h1>
        </div>
        <Badge tone={pending.data.payments.length > 0 ? 'warn' : 'ok'}>
          {pending.data.payments.length} waiting
        </Badge>
      </div>

      <p className="m-0 text-xs text-muted">
        Match the reference against the restaurant&apos;s bKash/Nagad/bank statement before
        confirming. Confirming settles the order.
      </p>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      {pending.data.payments.length === 0 ? (
        <EmptyState
          title="No claims waiting"
          hint="Guests who scan the payment QR and tap “I have paid” appear here."
        />
      ) : (
        <div className="space-y-3">
          {pending.data.payments.map((payment) => (
            <Card key={payment.payment_id} className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="m-0 font-semibold">
                    Table {payment.table_label ?? '-'} · {payment.order_no}
                  </p>
                  <p className="m-0 text-xs text-muted">
                    claimed {new Date(payment.claimed_at).toLocaleTimeString()}
                  </p>
                  <p className="m-0 text-sm">
                    {formatMoney(payment.amount)}
                    {payment.tip_amount !== '0.00'
                      ? ` + ${formatMoney(payment.tip_amount)} tip`
                      : ''}
                  </p>
                  {payment.customer_reference ? (
                    <p className="m-0 text-xs text-muted">
                      ref: <span className="font-mono">{payment.customer_reference}</span>
                    </p>
                  ) : (
                    <p className="m-0 text-xs text-warn">No reference supplied</p>
                  )}
                </div>
                <Badge tone="warn">pending</Badge>
              </div>
              <div className="flex gap-2">
                <Button
                  onClick={() => void decide(payment, 'confirm')}
                  disabled={busy === payment.payment_id}
                >
                  Confirm received
                </Button>
                <Button
                  variant="danger"
                  onClick={() => void decide(payment, 'reject')}
                  disabled={busy === payment.payment_id}
                >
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
