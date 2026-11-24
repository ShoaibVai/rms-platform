import type {
  OrderDetail,
  PaymentQrClaimResponse,
  PaymentQrOptionsResponse,
  ReceiptResponse,
} from '@rms/shared-types';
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

const SPLIT_OPTIONS = [1, 2, 3, 4] as const;
const TIP_OPTIONS = [0, 5, 10] as const;

function shareOf(amount: string, parts: number): string {
  const [whole = '0', fraction = ''] = amount.split('.');
  const minor = Number(`${whole}${(fraction + '00').slice(0, 2)}`.replace(/\D/g, '') || '0');
  const share = Math.round(minor / Math.max(1, parts));
  return `${Math.floor(share / 100)}.${String(share % 100).padStart(2, '0')}`;
}

function tipOf(amount: string, percent: number): string {
  const [whole = '0', fraction = ''] = amount.split('.');
  const minor = Number(`${whole}${(fraction + '00').slice(0, 2)}`.replace(/\D/g, '') || '0');
  const tip = Math.round((minor * percent) / 100);
  return `${Math.floor(tip / 100)}.${String(tip % 100).padStart(2, '0')}`;
}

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
  const [claim, setClaim] = useState<PaymentQrClaimResponse | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [splitWays, setSplitWays] = useState(1);
  const [tipPercent, setTipPercent] = useState(0);
  const [methodId, setMethodId] = useState<string | null>(null);

  const order = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => api.get<OrderDetail>(`/g/orders/${orderId}`),
    refetchInterval: online ? 15_000 : false,
  });

  const closed = order.data?.status === 'closed';
  const options = useQuery({
    queryKey: ['pay-options', orderId],
    queryFn: () => api.get<PaymentQrOptionsResponse>(`/g/orders/${orderId}/pay/options`),
    enabled: Boolean(order.data) && !closed,
  });
  const receipt = useQuery({
    queryKey: ['receipt', orderId],
    queryFn: () => api.get<ReceiptResponse>(`/g/orders/${orderId}/receipt`),
    enabled: closed,
  });

  useEffect(() => {
    if (methodId) return;
    const first = options.data?.methods[0];
    if (first) setMethodId(first.id);
  }, [methodId, options.data]);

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
  const available = options.data?.amount ?? '0.00';
  const share = shareOf(available, splitWays);
  const tip = tipOf(share, tipPercent);
  const selectedMethod = options.data?.methods.find((method) => method.id === methodId) ?? null;

  const callWaiter = async (): Promise<void> => {
    setHelpSent(true);
    try {
      await api.post('/g/human-help', { reason: 'Guest requested help at the table' });
    } catch {
      setHelpSent(false);
    }
  };

  const claimCash = async (): Promise<void> => {
    setPaymentError(null);
    try {
      await api.post(`/g/orders/${orderId}/pay/cash-claim`, {});
      setClaim({
        payment_id: 'cash',
        status: 'pending' as const,
        amount: available,
        tip_amount: '0.00',
      });
    } catch (caught) {
      setPaymentError(problemText(caught));
    }
  };

  const claimQr = async (): Promise<void> => {
    setPaymentError(null);
    if (!selectedMethod) {
      setPaymentError('Choose how you paid.');
      return;
    }
    try {
      const created = await api.post<PaymentQrClaimResponse>(`/g/orders/${orderId}/pay/qr-claim`, {
        method_id: selectedMethod.id,
        amount: share,
        ...(tip !== '0.00' ? { tip_amount: tip } : {}),
        ...(reference.trim() ? { customer_reference: reference.trim() } : {}),
      });
      setClaim(created);
      await queryClient.invalidateQueries({ queryKey: ['order', orderId] });
      await queryClient.invalidateQueries({ queryKey: ['pay-options', orderId] });
    } catch (caught) {
      setPaymentError(
        caught instanceof ApiError && caught.isConflict
          ? `${problemText(caught)} Ask a waiter if you already paid.`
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
                {line.qty} x {line.name}
              </p>
              {line.modifiers.length > 0 ? (
                <p className="m-0 text-xs text-muted">
                  {line.modifiers.map((m) => m.name).join(' · ')}
                </p>
              ) : null}
              {line.allergy_callout ? (
                <p className="m-0 text-xs font-bold text-danger">{line.allergy_callout}</p>
              ) : null}
              {line.notes ? <p className="m-0 text-xs text-muted">"{line.notes}"</p> : null}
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
            value={`-${formatMoney(data.totals.discount, { currency: data.currency })}`}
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

      {closed ? (
        <>
          <ReceiptCard
            receipt={receipt.data}
            pending={receipt.isPending}
            currency={data.currency}
          />
          <ReviewCard orderId={orderId} />
        </>
      ) : claim ? (
        <Card className="space-y-2 p-4">
          <p className="m-0 font-semibold">
            {claim.payment_id === 'cash' ? 'Waiter called' : 'Payment sent for confirmation'}
          </p>
          <p className="m-0 text-sm text-muted">
            {claim.payment_id === 'cash'
              ? 'A waiter will come to the table to collect payment.'
              : 'Show this to the waiter if asked. The order closes once the restaurant confirms the transfer.'}
          </p>
          <p className="m-0 text-sm">
            {formatMoney(claim.amount, { currency: data.currency })}
            {claim.tip_amount !== '0.00'
              ? ` + ${formatMoney(claim.tip_amount, { currency: data.currency })} tip`
              : ''}
          </p>
          {reference ? <p className="m-0 break-all text-xs text-muted">ref: {reference}</p> : null}
        </Card>
      ) : (
        <section className="space-y-3 rounded-xl border border-line p-4">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Pay the bill</h2>
            <span className="text-sm font-semibold">
              {formatMoney(available, { currency: data.currency })} due
            </span>
          </div>

          {options.isPending ? <Skeleton lines={3} /> : null}
          {options.isError ? (
            <p className="m-0 text-sm text-danger">Payment options unavailable. Ask a waiter.</p>
          ) : null}

          {options.data && options.data.methods.length > 0 ? (
            <>
              <div className="flex flex-wrap gap-2">
                {options.data.methods.map((method) => (
                  <button
                    key={method.id}
                    type="button"
                    className="rms-chip"
                    aria-pressed={methodId === method.id}
                    onClick={() => setMethodId(method.id)}
                  >
                    {method.label}
                  </button>
                ))}
              </div>

              {selectedMethod ? (
                <div className="flex flex-wrap items-start gap-4">
                  <img
                    src={selectedMethod.qr_image}
                    alt={`${selectedMethod.label} payment QR`}
                    className="h-44 w-44 rounded-xl border border-line bg-white object-contain p-2"
                  />
                  <div className="min-w-[12rem] flex-1 space-y-1">
                    <p className="m-0 text-sm font-semibold">{selectedMethod.label}</p>
                    {selectedMethod.account_name ? (
                      <p className="m-0 text-xs text-muted">{selectedMethod.account_name}</p>
                    ) : null}
                    {selectedMethod.account_number ? (
                      <p className="m-0 font-mono text-xs">{selectedMethod.account_number}</p>
                    ) : null}
                    {selectedMethod.note ? (
                      <p className="m-0 text-xs text-muted">{selectedMethod.note}</p>
                    ) : null}
                    <p className="m-0 text-xs text-muted">
                      Reference to write: <span className="font-mono">{data.order_no}</span>
                    </p>
                    <p className="m-0 text-xs text-muted">
                      Pay exactly <strong>{formatMoney(share, { currency: data.currency })}</strong>{' '}
                      then tap “I have paid”.
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="space-y-2">
                <p className="rms-label">Split the bill</p>
                <div className="flex flex-wrap gap-2">
                  {SPLIT_OPTIONS.map((ways) => (
                    <button
                      key={ways}
                      type="button"
                      className="rms-chip"
                      aria-pressed={splitWays === ways}
                      onClick={() => setSplitWays(ways)}
                    >
                      {ways === 1 ? 'Full bill' : `${ways} ways`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <p className="rms-label">Tip</p>
                <div className="flex flex-wrap gap-2">
                  {TIP_OPTIONS.map((percent) => (
                    <button
                      key={percent}
                      type="button"
                      className="rms-chip"
                      aria-pressed={tipPercent === percent}
                      onClick={() => setTipPercent(percent)}
                    >
                      {percent === 0
                        ? 'No tip'
                        : `${percent}% · ${formatMoney(tipOf(share, percent), {
                            currency: data.currency,
                          })}`}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <span className="rms-label">Payment reference (optional)</span>
                <input
                  className="rms-input"
                  value={reference}
                  maxLength={120}
                  placeholder="Transaction ID from your banking app"
                  onChange={(event) => setReference(event.target.value)}
                />
              </label>

              <p className="m-0 text-xs text-muted">
                You pay {formatMoney(share, { currency: data.currency })}
                {tip !== '0.00'
                  ? ` + ${formatMoney(tip, { currency: data.currency })} tip`
                  : ''}{' '}
                directly to the restaurant.
              </p>

              <Button size="lg" className="w-full" onClick={() => void claimQr()}>
                I have paid
              </Button>
            </>
          ) : null}

          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            <Button variant="ghost" onClick={() => void claimCash()}>
              Pay cash to a waiter
            </Button>
            <Button variant="ghost" onClick={() => void callWaiter()} disabled={helpSent}>
              {helpSent ? 'Waiter is on the way' : 'Call a waiter'}
            </Button>
          </div>
        </section>
      )}

      {paymentError ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {paymentError}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={onMenu}>
          Order more
        </Button>
      </div>
    </div>
  );
}

function ReceiptCard({
  receipt,
  pending,
  currency,
}: {
  receipt: ReceiptResponse | undefined;
  pending: boolean;
  currency: string;
}): JSX.Element {
  if (pending) return <Skeleton lines={3} />;
  if (!receipt) {
    return (
      <Card className="p-4 text-sm text-muted">Paid. Your receipt will appear here shortly.</Card>
    );
  }

  return (
    <Card className="space-y-2 p-4">
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Receipt</h2>
        <Button variant="ghost" onClick={() => window.print()}>
          Print
        </Button>
      </div>
      <p className="m-0 text-sm text-muted">Order {receipt.order_no}</p>
      <div className="space-y-1 text-sm">
        <Row label="Subtotal" value={formatMoney(receipt.totals.subtotal, { currency })} />
        <Row label="Tax" value={formatMoney(receipt.totals.tax, { currency })} />
        <Row label="Service" value={formatMoney(receipt.totals.service_charge, { currency })} />
        <div className="flex items-center justify-between border-t border-line pt-1 font-semibold">
          <span>Total</span>
          <span>{formatMoney(receipt.totals.total, { currency })}</span>
        </div>
      </div>
      {receipt.payments.map((payment) => (
        <p key={payment.payment_id} className="m-0 text-xs text-muted">
          {payment.method.replaceAll('_', ' ')} · {formatMoney(payment.amount, { currency })}
          {payment.tip_amount !== '0.00'
            ? ` + ${formatMoney(payment.tip_amount, { currency })} tip`
            : ''}{' '}
          · {payment.status}
        </p>
      ))}
      <p className="m-0 text-xs text-muted">Thank you. Please leave a review at the counter.</p>
    </Card>
  );
}

function ReviewCard({ orderId }: { orderId: string }): JSX.Element {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (done) {
    return (
      <Card className="p-4">
        <p className="m-0 font-semibold">Thank you for the review.</p>
        <p className="m-0 text-sm text-muted">The manager sees it in the review inbox.</p>
      </Card>
    );
  }

  return (
    <Card className="space-y-3 p-4">
      <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">How was it?</h2>
      <div className="flex gap-1" role="group" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((value) => (
          <button
            key={value}
            type="button"
            className="text-2xl"
            aria-pressed={rating === value}
            aria-label={`${value} star${value === 1 ? '' : 's'}`}
            onClick={() => setRating(value)}
          >
            {value <= rating ? '★' : '☆'}
          </button>
        ))}
      </div>
      <textarea
        className="rms-textarea"
        rows={2}
        maxLength={2_000}
        placeholder="Anything we should know? (optional)"
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      {error ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <Button
        disabled={rating === 0}
        onClick={() => {
          setError(null);
          void api
            .post(`/g/orders/${orderId}/review`, {
              rating,
              ...(comment.trim() ? { comment: comment.trim() } : {}),
            })
            .then(() => setDone(true))
            .catch((caught: unknown) => {
              if (caught instanceof ApiError && caught.isConflict) setDone(true);
              else setError(problemText(caught));
            });
        }}
      >
        Send review
      </Button>
    </Card>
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
