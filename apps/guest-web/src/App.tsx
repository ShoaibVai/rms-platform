import { cartUpdatedPayloadSchema, type Cart, type CreateOrderResponse } from '@rms/shared-types';
import {
  Badge,
  ConnectivityBanner,
  EmptyState,
  Button,
  Spinner,
  connectRealtime,
  directionFor,
  useHashRoute,
  useOnline,
  useOutboxCount,
  useOutboxFlush,
} from '@rms/ui-kit';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { outbox } from './api.js';
import { useCartOverlay } from './cart.js';
import { cartQueryKey, useGuestCart } from './cart-sync.js';
import { loadSession, mintSession, type GuestSession } from './session.js';
import { CartScreen } from './screens/Cart.js';
import { LandingScreen } from './screens/Landing.js';
import { ItemSheet, MenuScreen } from './screens/Menu.js';
import { OrderScreen } from './screens/Order.js';
import { VoiceScreen } from './screens/Voice.js';

export function App(): JSX.Element {
  const [session, setSession] = useState<GuestSession | null>(() => loadSession());
  const [booting, setBooting] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [locale, setLocale] = useState<'en' | 'bn'>(() => loadSession()?.locale ?? 'en');
  const { path, navigate } = useHashRoute('/menu');
  const online = useOnline();
  const pending = useOutboxCount(outbox);
  const queryClient = useQueryClient();
  const cart = useGuestCart(session?.branch.id ?? '');
  const settleCartOps = useCartOverlay((state) => state.settle);
  const resetCartOps = useCartOverlay((state) => state.reset);
  const cartCount = cart.cart?.items.reduce((sum, line) => sum + line.qty, 0) ?? 0;

  // QR landing: `?table=<qr_token>` mints the guest session (CUS-01).
  useEffect(() => {
    if (session) return;
    const table = new URLSearchParams(window.location.search).get('table');
    if (!table) return;
    setBooting(true);
    mintSession(table)
      .then((minted) => {
        setSession(minted);
        setLocale(minted.locale);
        navigate('/menu');
      })
      .catch((error: unknown) =>
        setBootError(error instanceof Error ? error.message : 'Invalid table code'),
      )
      .finally(() => setBooting(false));
  }, []);

  /**
   * ADR-002: one guest socket for the whole app. `cart.updated` carries the full
   * snapshot, so the client only applies a strictly newer version and ignores a
   * replay that is behind what is already on screen.
   */
  useEffect(() => {
    if (!session) return;
    const connection = connectRealtime({
      namespace: '/guest',
      token: session.session_token,
      cursorKey: 'rms.guest.lastEventId',
      onEvent: (envelope) => {
        if (envelope.type !== 'cart.updated') return;
        const parsed = cartUpdatedPayloadSchema.safeParse(envelope.payload);
        if (!parsed.success) return;
        const snapshot = parsed.data;
        const key = cartQueryKey(session.branch.id);
        const current = queryClient.getQueryData<Cart>(key);
        if (current && snapshot.version <= current.version) return;
        queryClient.setQueryData(key, {
          guest_session_id: snapshot.guest_session_id,
          cart_id: snapshot.cart_id,
          table_id: snapshot.table_id,
          version: snapshot.version,
          status: snapshot.status,
          items: snapshot.items,
          totals: snapshot.totals,
          filters: snapshot.filters,
        } satisfies Cart);
      },
      onResync: () => {
        void queryClient.invalidateQueries();
      },
    });
    return () => connection.disconnect();
  }, [queryClient, session]);

  /**
   * One flush owner (ADR-006): cart writes settle their optimistic overlay rows,
   * and an accepted queued order follows the guest to the order screen.
   */
  useOutboxFlush(
    outbox,
    (result) => {
      const settled = [...result.accepted, ...result.rejected];
      const cartKeys = settled
        .filter((entry) => entry.write.path.startsWith('/g/cart'))
        .map((entry) => entry.write.key);
      if (cartKeys.length > 0) {
        // Refetch first so the server snapshot replaces the optimistic row, then
        // drop the overlay entries that produced it (no visible flicker).
        void queryClient
          .invalidateQueries({ queryKey: ['cart'] })
          .finally(() => settleCartOps(cartKeys));
      }
      if (result.rejected.some((entry) => entry.write.path === '/g/cart/checkout')) {
        setSyncNotice(
          'Your saved order could not be placed because the cart changed — review it and try again.',
        );
      } else if (result.rejected.some((entry) => entry.write.path.startsWith('/g/cart'))) {
        setSyncNotice('A saved cart change could not be applied — the cart was refreshed.');
      }

      for (const accepted of result.accepted) {
        // `/g/orders` is the pre-ADR-013 queue; both return `{ order, order_events_cursor }`.
        if (accepted.write.path !== '/g/orders' && accepted.write.path !== '/g/cart/checkout') {
          continue;
        }
        const response = accepted.response as CreateOrderResponse | null;
        const orderId = response?.order?.id;
        if (!orderId) continue;
        resetCartOps();
        void queryClient.invalidateQueries({ queryKey: ['order', orderId] });
        onAcceptedOrder(orderId);
      }
    },
    // Never replay a guest write without a token: a 401 is terminal in the
    // outbox and would drop the queued order instead of retrying later.
    { enabled: Boolean(session) },
  );

  function onAcceptedOrder(orderId: string): void {
    navigate(`/order/${orderId}`);
  }

  if (!session) {
    if (booting) {
      return (
        <div className="guest-shell flex min-h-dvh items-center justify-center">
          <Spinner label="Opening your table…" />
        </div>
      );
    }
    return (
      <LandingScreen busy={booting} error={bootError} onSession={(minted) => setSession(minted)} />
    );
  }

  const itemMatch = /^\/item\/([0-9a-f-]+)$/.exec(path);
  const orderMatch = /^\/order\/([0-9a-f-]+)$/.exec(path);

  return (
    <div className="min-h-dvh" dir={directionFor(locale)}>
      <header className="sticky top-0 z-10 border-b border-line bg-[color-mix(in_srgb,var(--rms-bg)_88%,transparent)] backdrop-blur">
        <div className="guest-shell flex items-center justify-between gap-3 py-3">
          <button type="button" className="text-left" onClick={() => navigate('/menu')}>
            <p className="m-0 text-[0.7rem] uppercase tracking-[0.25em] text-muted">Table</p>
            <p className="rms-display m-0 text-lg leading-tight">{session.table.label}</p>
          </button>
          <div className="flex items-center gap-2">
            <Badge tone={online ? 'ok' : 'danger'}>{online ? 'live' : 'offline'}</Badge>
            <button type="button" className="rms-chip" onClick={() => navigate('/voice')}>
              Voice
            </button>
            <button
              type="button"
              className="rms-chip"
              onClick={() => setLocale((value) => (value === 'en' ? 'bn' : 'en'))}
              aria-label="Toggle language"
            >
              {locale.toUpperCase()}
            </button>
            <Button variant="ghost" onClick={() => navigate('/cart')}>
              Order{cartCount > 0 ? ` · ${cartCount}` : ''}
            </Button>
          </div>
        </div>
        <div className="guest-shell pb-2">
          <ConnectivityBanner online={online} pending={pending} />
          {syncNotice ? (
            <p className="m-0 mt-2 text-xs text-muted" role="status">
              {syncNotice}{' '}
              <button type="button" className="underline" onClick={() => setSyncNotice(null)}>
                dismiss
              </button>
            </p>
          ) : null}
        </div>
      </header>

      <main>
        {path === '/voice' ? (
          <VoiceScreen
            session={session}
            locale={locale}
            onMenu={() => navigate('/menu')}
            onCart={() => navigate('/cart')}
            onOrder={(id) => navigate(`/order/${id}`)}
          />
        ) : orderMatch?.[1] ? (
          <OrderScreen session={session} orderId={orderMatch[1]} onMenu={() => navigate('/menu')} />
        ) : path === '/cart' ? (
          <CartScreen
            session={session}
            onMenu={() => navigate('/menu')}
            onQueued={() => navigate('/queued')}
            onOrder={(id) => navigate(`/order/${id}`)}
          />
        ) : path === '/queued' ? (
          <QueuedScreen onMenu={() => navigate('/menu')} />
        ) : (
          <>
            <MenuScreen
              session={session}
              locale={locale}
              cartCount={cartCount}
              onOpenItem={(id) => navigate(`/item/${id}`)}
              onOpenCart={() => navigate('/cart')}
              onVoice={() => navigate('/voice')}
            />
            {itemMatch?.[1] ? (
              <ItemSheet
                session={session}
                itemId={itemMatch[1]}
                locale={locale}
                onClose={() => navigate('/menu')}
                onAdded={() => navigate('/cart')}
              />
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}

function QueuedScreen({ onMenu }: { onMenu: () => void }): JSX.Element {
  const pending = useOutboxCount(outbox);

  return (
    <div className="guest-shell space-y-4 pt-6">
      {pending > 0 ? (
        <>
          <h1 className="rms-display m-0 text-3xl">Order saved</h1>
          <p className="m-0 text-muted">
            Your order is on this device and will be sent the moment the connection returns. Keep
            this page open — nothing is lost.
          </p>
          <p className="m-0 text-sm">
            <span className="rms-badge rms-badge--warn">{pending} waiting to sync</span>
          </p>
        </>
      ) : (
        <EmptyState
          title="Nothing waiting"
          hint="Your queued order has already been sent."
          action={<Button onClick={onMenu}>Back to menu</Button>}
        />
      )}
    </div>
  );
}
