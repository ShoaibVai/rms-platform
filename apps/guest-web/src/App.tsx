import type { CreateOrderResponse } from '@rms/shared-types';
import {
  Badge,
  ConnectivityBanner,
  EmptyState,
  Button,
  Spinner,
  directionFor,
  useHashRoute,
  useOnline,
  useOutboxCount,
  useOutboxFlush,
} from '@rms/ui-kit';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { outbox } from './api.js';
import { useCart } from './cart.js';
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
  const [locale, setLocale] = useState<'en' | 'bn'>(() => loadSession()?.locale ?? 'en');
  const { path, navigate } = useHashRoute('/menu');
  const online = useOnline();
  const pending = useOutboxCount(outbox);
  const cartCount = useCart((state) => state.lines.reduce((sum, line) => sum + line.qty, 0));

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
        </div>
      </header>

      <main>
        {path === '/voice' ? (
          <VoiceScreen
            session={session}
            locale={locale}
            onMenu={() => navigate('/menu')}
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
          <QueuedScreen
            onMenu={() => navigate('/menu')}
            onOrder={(id) => navigate(`/order/${id}`)}
          />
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

function QueuedScreen({
  onMenu,
  onOrder,
}: {
  onMenu: () => void;
  onOrder: (id: string) => void;
}): JSX.Element {
  const queryClient = useQueryClient();
  const pending = useOutboxCount(outbox);

  useOutboxFlush(outbox, (result) => {
    for (const accepted of result.accepted) {
      if (accepted.write.path !== '/g/orders') continue;
      const response = accepted.response as CreateOrderResponse | null;
      const orderId = response?.order?.id;
      if (orderId) {
        void queryClient.invalidateQueries({ queryKey: ['order', orderId] });
        onOrder(orderId);
      }
    }
  });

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
