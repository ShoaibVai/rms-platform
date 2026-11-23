import type { OrderDetail, PaymentInitResponse } from '@rms/shared-types';
import {
  ApiError,
  Badge,
  Button,
  Card,
  ErrorState,
  Skeleton,
  formatMoney,
  problemText,
  useOnline,
  connectRealtime,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import type { GuestSession } from '../session.js';

const STATUS_TONE: Record<string, 'neutral' | 'ok' | 'warn' | 'danger'> = {
  placed: 'warn',
  fired: 'warn',
  partially_ready: 'warn',
  ready: 'ok',
  served: 'ok',
  closed: 'ok',
  voided: 'danger',
  unpaid: 'warn',
  draft: 'neutral',
};

export function OrderScreen({
  session,
  orderId,
  onMenu,
}: {
  session: GuestSession;
  orderId: string;
  onMenu: () => void;
}): JSX.Element {
  const online = useOnline();
  const queryClient = useQueryClient();
  const [helpSent, setHelpSent] = useState(false);
  const [payment, setPayment] = useState<PaymentInitResponse | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  const order = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => api.get<OrderDetail>(`/g/orders/${orderId}`),
    refetchInterval: online ? 15_000 : false,
  });

  useEffect(() => {
    if (!session.session_token) return;
    const connection = connectRealtime({
      namespace: '/guest',
      token: session.session_token,
      cursorKey: 'rms.guest.lastEventId',
      orderId,
      onEvent: (envelope) => {
        void queryClient.invalidateQueries({ queryKey: ['order', orderId] });
        if (envelope.type.startsWith('item.') || envelope.type === 'menu.published') {
          void queryClient.invalidateQueries({ queryKey: ['menu'] });
        }
      },
      onResync: () => {
        void queryClient.invalidateQueries();
      },
    });
    return () => connection.disconnect();
  }, [orderId, queryClient, session.session_token]);

  if (order.isPending) {
    return (
      <div className="guest-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }

  if (order.isError || !order.data) {
    return (
      <div className="guest-shell pt-6">
        <ErrorState message="We could not find this order." onRetry={() => void order.refetch()} />
      </div>
    );
  }

  const data = order.data;

  const callWaiter = async (): Promise<void> => {
    setHelpSent(true);
    try {
      await api.post('/g/human-help', { reason: 'Guest requested help at the table' });
    } catch {
      setHelpSent(false);
    }
  };

  const startPayment = async (method: 'upi_qr' | 'card'): Promise<void> => {
    setPaymentError(null);
    try {
      setPayment(await api.post<PaymentInitResponse>(`/g/orders/${orderId}/pay/init`, { method }));
    } catch (caught) {
      setPaymentError(
        caught instanceof ApiError && caught.status === 503
          ? 'Card payments are not enabled at this restaurant yet.'
          : problemText(caught),
      );
    }
  };

  return (
    <div className="guest-shell space-y-5 pt-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Order</p>
          <h1 className="rms-display m-0 text-3xl" data-testid="order-no">
            {data.order_no}
          </h1>
        </div>
        <Badge tone={STATUS_TONE[data.status] ?? 'neutral'}>
          {data.status.replaceAll('_', ' ')}
        </Badge>
      </div>

      <Card className="space-y-3 p-4">
        {data.items.map((line) => (
          <div
            key={line.line_id}
            className="flex items-start justify-between gap-3 border-b border-line/60 pb-3 last:border-0 last:pb-0"
          >
            <div>
              <p className="m-0 text-sm font-semibold">
                {line.qty} × {line.name}
              </p>
              {line.modifiers.length > 0 ? (
                <p className="m-0 text-xs text-muted">
                  {line.modifiers.map((m) => m.name).join(' · ')}
                </p>
              ) : null}
              {line.allergy_callout ? (
                <p className="m-0 text-xs font-bold text-danger">{line.allergy_callout}</p>
              ) : null}
              {line.notes ? <p className="m-0 text-xs text-muted">“{line.notes}”</p> : null}
            </div>
            <span className="text-sm">
              {formatMoney(line.unit_price, { currency: data.currency })}
            </span>
          </div>
        ))}
      </Card>

      <div className="space-y-1 rounded-xl border border-line px-4 py-3 text-sm">
        <Row
          label="Subtotal"
          value={formatMoney(data.totals.subtotal, { currency: data.currency })}
        />
        <Row label="Tax" value={formatMoney(data.totals.tax, { currency: data.currency })} />
        <Row
          label="Service"
          value={formatMoney(data.totals.service_charge, { currency: data.currency })}
        />
        {data.totals.discount !== '0.00' ? (
          <Row
            label="Discount"
            value={`−${formatMoney(data.totals.discount, { currency: data.currency })}`}
          />
        ) : null}
        <div className="flex items-center justify-between border-t border-line pt-2 font-semibold">
          <span>Total</span>
          <span data-testid="order-total">
            {formatMoney(data.totals.total, { currency: data.currency })}
          </span>
        </div>
      </div>

      {data.estimated_prep_min !== null ? (
        <p className="m-0 text-sm text-muted">Estimated prep · {data.estimated_prep_min} min</p>
      ) : null}

      <section className="space-y-2">
        <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Progress</h2>
        <ol className="m-0 list-none space-y-2 p-0">
          {data.timeline.map((entry, index) => (
            <li key={`${entry.event_type}-${index}`} className="flex items-center gap-3 text-sm">
              <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
              <span className="font-medium">{entry.event_type.replaceAll('_', ' ')}</span>
              <span className="text-xs text-muted">
                {new Date(entry.occurred_at).toLocaleTimeString('en', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {payment ? (
        <Card className="space-y-2 p-4">
          <p className="m-0 font-semibold">Payment started</p>
          {payment.qr_payload ? (
            <p className="m-0 break-all text-xs text-muted">{payment.qr_payload}</p>
          ) : null}
          {payment.gateway_session_url ? (
            <a
              className="rms-btn"
              href={payment.gateway_session_url}
              target="_blank"
              rel="noreferrer"
            >
              Open secure checkout
            </a>
          ) : (
            <p className="m-0 text-sm text-muted">
              Follow the payment prompt on the restaurant device. The order closes automatically
              when paid.
            </p>
          )}
        </Card>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => void startPayment('upi_qr')}>
            Pay by UPI
          </Button>
          <Button variant="ghost" onClick={() => void startPayment('card')}>
            Pay by card
          </Button>
        </div>
      )}
      {paymentError ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {paymentError}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => void callWaiter()} disabled={helpSent}>
          {helpSent ? 'Waiter is on the way' : 'Call a waiter'}
        </Button>
        <Button variant="ghost" onClick={onMenu}>
          Order more
        </Button>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="flex items-center justify-between text-muted">
      <span>{label}</span>
      <span className="text-ink">{value}</span>
    </div>
  );
}
