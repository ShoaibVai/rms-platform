import type { Cart, MenuResponse, VoiceFsmState, VoiceServerFrame } from '@rms/shared-types';
import { cartSchema } from '@rms/shared-types';
import {
  Badge,
  Button,
  Card,
  Field,
  Spinner,
  enqueueGuestCartWrite,
  formatMoney,
  isVoiceSessionRequired,
  pickI18n,
  problemText,
  useOnline,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, outbox } from '../api.js';
import { useCartOverlay } from '../cart.js';
import { agentClient, cartClient, cartQueryKey, useGuestCart } from '../cart-sync.js';
import type { GuestSession } from '../session.js';
import { VoiceClient } from '../voice.js';

/**
 * SCR-01/02 (CUS-11/13/14): persona greeting + conversational ordering with a
 * live transcript, live cart, menu highlighting, quick replies, allergy chips
 * and a text fallback. Voice is always optional: when the WS is unavailable the
 * quick-reply chips still add to the durable cart (ADR-013).
 */

const FALLBACK_REPLIES = [
  "What's popular?",
  'Show vegetarian options',
  'Something spicy',
  'Checkout my order',
];
const ALLERGENS = ['peanuts', 'tree nuts', 'dairy', 'gluten', 'shellfish', 'egg'];
const STATE_LABEL: Record<VoiceFsmState, string> = {
  idle: 'Ready',
  listening: 'Listening',
  transcribing: 'Transcribing',
  thinking: 'Thinking',
  toolcall: 'Working',
  speaking: 'Speaking',
  error: 'Something went wrong',
  handoff: 'Waiter requested',
  closed: 'Closed',
};

interface Turn {
  role: 'guest' | 'agent';
  text: string;
}

export function VoiceScreen({
  session,
  locale,
  onMenu,
  onCart,
  onOrder,
}: {
  session: GuestSession;
  locale: 'en' | 'bn';
  onMenu: () => void;
  onCart: () => void;
  onOrder: (id: string) => void;
}): JSX.Element {
  const queryClient = useQueryClient();
  const online = useOnline();
  const menuQuery = useQuery({
    queryKey: ['menu', session.branch.id],
    queryFn: () => api.get<MenuResponse>('/g/menu'),
    staleTime: 60_000,
  });
  const menu = menuQuery.data;
  const { cart } = useGuestCart(session.branch.id);
  const pushCartOp = useCartOverlay((state) => state.push);
  const quickReplies = useQuery({
    queryKey: ['agent-quick-replies', session.branch.id, locale],
    queryFn: () => agentClient.quickReplies(locale),
    staleTime: 120_000,
  });
  const replies = quickReplies.data?.replies ?? [];

  const clientRef = useRef<VoiceClient | null>(null);
  // Kept in a ref so a re-rendered callback never reconnects the WS session.
  const onOrderRef = useRef(onOrder);
  useEffect(() => {
    onOrderRef.current = onOrder;
  }, [onOrder]);
  const [attempt, setAttempt] = useState(0);
  const [connected, setConnected] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [persona, setPersona] = useState<{ name: string; avatar_url: string | null } | null>(null);
  const [greeting, setGreeting] = useState('');
  const [state, setState] = useState<VoiceFsmState>('idle');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [partial, setPartial] = useState('');
  const [listening, setListening] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [allergens, setAllergens] = useState<string[]>([]);
  const [helpSent, setHelpSent] = useState(false);

  useEffect(() => {
    const client = new VoiceClient({
      token: session.session_token,
      locale,
      onFrame: (frame: VoiceServerFrame) => {
        switch (frame.type) {
          case 'session.ready':
            setPersona(frame.persona);
            setGreeting(frame.greeting);
            setState('listening');
            setTurns((current) =>
              current.length > 0 ? current : [{ role: 'agent', text: frame.greeting }],
            );
            break;
          case 'agent.state':
            setState(frame.state);
            if (frame.state !== 'listening') setListening(false);
            break;
          case 'transcript.partial':
            setPartial(frame.text);
            break;
          case 'transcript.final':
            setPartial('');
            setTurns((current) => [...current, { role: 'guest', text: frame.text }]);
            break;
          case 'cart.delta': {
            const parsed = cartSchema.safeParse(frame.cart);
            if (!parsed.success) break;
            // ADR-013: apply the snapshot only when it is newer than what we hold.
            const key = cartQueryKey(session.branch.id);
            const current = queryClient.getQueryData<Cart>(key);
            if (!current || parsed.data.version > current.version) {
              queryClient.setQueryData(key, parsed.data);
            }
            break;
          }
          case 'order.created':
            setNotice(`Order ${frame.order.order_no} placed.`);
            onOrderRef.current(frame.order.id);
            break;
          case 'menu.item_sold_out':
            setNotice(`${frame.name} just sold out.`);
            void queryClient.invalidateQueries({ queryKey: ['menu'] });
            break;
          case 'handoff':
            setNotice('A waiter has been notified and is on the way.');
            break;
          case 'error':
            setError(frame.message);
            setListening(false);
            break;
          default:
            break;
        }
      },
      onClose: () => setConnected(false),
    });
    clientRef.current = client;
    setConnected(false);
    setConnectError(null);
    void client
      .connect()
      .then(() => setConnected(true))
      .catch((caught: unknown) =>
        setConnectError(caught instanceof Error ? caught.message : 'Voice unavailable.'),
      );

    return () => {
      client.close();
      clientRef.current = null;
    };
  }, [attempt, locale, queryClient, session.branch.id, session.session_token]);

  const highlighted = useMemo(() => {
    const spoken = `${turns
      .filter((turn) => turn.role === 'guest')
      .slice(-4)
      .map((turn) => turn.text)
      .join(' ')} ${partial}`.toLowerCase();
    if (!spoken.trim() || !menu) return [];
    return menu.items
      .filter((item) => {
        const name = pickI18n(item.name, locale).toLowerCase();
        return name.length > 2 && spoken.includes(name);
      })
      .slice(0, 4);
  }, [locale, menu, partial, turns]);

  const toggleMic = async (): Promise<void> => {
    const client = clientRef.current;
    if (!client) return;
    setError(null);
    if (listening) {
      client.stopCapture();
      setListening(false);
      return;
    }
    try {
      await client.startCapture();
      setListening(true);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Microphone unavailable. Use the text box instead.',
      );
    }
  };

  const send = (value: string): void => {
    const client = clientRef.current;
    const trimmed = value.trim();
    if (!client || !trimmed) return;
    setError(null);
    setTurns((current) => [...current, { role: 'guest', text: trimmed }]);
    client.sendText(trimmed);
  };

  /**
   * UI-11: a quick reply either goes through the live agent (which adds the item
   * with tools) or, with no session, straight into the durable cart.
   */
  const applyQuickReply = async (reply: {
    label: string;
    menu_item_id: string;
    price: string;
  }): Promise<void> => {
    if (connected) {
      send(`Add ${reply.label}`);
      return;
    }
    setError(null);
    try {
      if (!online) {
        const queued = await enqueueGuestCartWrite(outbox, {
          kind: 'add',
          body: { menu_item_id: reply.menu_item_id, qty: 1, modifier_ids: [] },
        });
        pushCartOp({
          key: queued.key,
          kind: 'add',
          add: {
            menu_item_id: reply.menu_item_id,
            name: reply.label,
            unit_price: reply.price,
            qty: 1,
            modifiers: [],
            notes: null,
          },
        });
        setNotice(`${reply.label} saved — it will sync with your cart.`);
        return;
      }
      const next = await cartClient.add({
        menu_item_id: reply.menu_item_id,
        qty: 1,
        modifier_ids: [],
      });
      queryClient.setQueryData(cartQueryKey(session.branch.id), next);
      setNotice(`Added ${reply.label}.`);
    } catch (caught) {
      setError(problemText(caught));
    }
  };

  /** UI-16: typed turns attach to the active session; no implicit session is made. */
  const submitText = async (): Promise<void> => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setError(null);
    setTurns((current) => [...current, { role: 'guest', text: trimmed }]);
    setText('');
    if (connected) {
      clientRef.current?.sendText(trimmed);
      return;
    }
    try {
      await agentClient.turn({ role: 'guest', text: trimmed, tool_calls: [], latency_ms: {} });
      setNotice('Saved to your voice session.');
    } catch (caught) {
      if (isVoiceSessionRequired(caught)) {
        setNotice('The voice waiter needs an active session — tap “Try again” to reconnect.');
        return;
      }
      setError(problemText(caught));
    }
  };

  const callHuman = async (): Promise<void> => {
    setHelpSent(true);
    try {
      await api.post('/g/human-help', { reason: 'Guest requested help from the voice screen' });
      setNotice('A waiter is on the way.');
    } catch (caught) {
      setHelpSent(false);
      setError(problemText(caught));
    }
  };

  return (
    <div className="guest-shell space-y-4 pt-4">
      <section className="flex items-center gap-4">
        <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-line bg-[var(--rms-surface)] text-2xl">
          {persona?.avatar_url ? (
            <img src={persona.avatar_url} alt="" className="h-full w-full object-cover" />
          ) : (
            <span aria-hidden="true">{(persona?.name ?? 'S').slice(0, 1)}</span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Virtual waiter</p>
          <h1 className="rms-display m-0 text-3xl">{persona?.name ?? 'Connecting.'}</h1>
          <p className="m-0 truncate text-xs text-muted">{greeting || 'One moment.'}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge tone={connected ? 'ok' : 'warn'}>
            {connected ? STATE_LABEL[state] : 'connecting'}
          </Badge>
          <button type="button" className="text-xs underline" onClick={onMenu}>
            Use the menu instead
          </button>
        </div>
      </section>

      {connectError ? (
        <p className="m-0 rounded-lg border border-line px-3 py-2 text-sm" role="status">
          The voice waiter is unavailable ({connectError}). You can still add dishes with the quick
          picks below.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </p>
      ) : null}

      {notice ? (
        <p className="m-0 rounded-lg border border-line px-3 py-2 text-sm" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}

      {highlighted.length > 0 ? (
        <section className="space-y-2">
          <p className="rms-label">Mentioned on the menu</p>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {highlighted.map((item) => (
              <button
                key={item.id}
                type="button"
                className="rms-chip shrink-0"
                onClick={() => send(`Add ${pickI18n(item.name, locale)}`)}
              >
                <span className="font-semibold">{pickI18n(item.name, locale)}</span>
                <span className="text-xs text-muted">{formatMoney(item.price)}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <Card className="max-h-[42dvh] space-y-2 overflow-y-auto p-4">
        {!connected && !connectError ? (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Opening the voice waiter.
          </div>
        ) : null}
        {turns.map((turn, index) => (
          <div
            key={`${turn.role}-${index}`}
            className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${
              turn.role === 'guest'
                ? 'ml-auto bg-[var(--rms-accent)] text-[var(--rms-accent-ink,#111)]'
                : 'bg-[var(--rms-surface)]'
            }`}
          >
            {turn.text}
          </div>
        ))}
        {partial ? (
          <div className="ml-auto max-w-[85%] rounded-2xl px-3 py-2 text-sm opacity-60">
            {partial}
          </div>
        ) : null}
        {listening ? (
          <p className="m-0 text-xs text-accent" role="status">
            Listening. Tap “Send” when you finish speaking.
          </p>
        ) : null}
        {state === 'thinking' || state === 'toolcall' ? (
          <div className="flex items-center gap-2 text-xs text-muted">
            <Spinner /> {STATE_LABEL[state]}.
          </div>
        ) : null}
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button size="lg" onClick={() => void toggleMic()} disabled={!connected}>
          {listening ? 'Send' : 'Tap to speak'}
        </Button>
        <Button variant="ghost" onClick={() => void callHuman()} disabled={helpSent}>
          {helpSent ? 'Waiter alerted' : 'Ask for a human'}
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {replies.length > 0
          ? replies.map((reply) => (
              <button
                key={reply.id}
                type="button"
                className="rms-chip"
                data-testid="quick-reply"
                onClick={() => void applyQuickReply(reply)}
              >
                <span className="font-semibold">{reply.label}</span>
                <span className="text-xs text-muted">
                  {formatMoney(reply.price, { currency: session.branch.currency })}
                </span>
              </button>
            ))
          : FALLBACK_REPLIES.map((reply) => (
              <button
                key={reply}
                type="button"
                className="rms-chip"
                onClick={() => send(reply)}
                disabled={!connected}
              >
                {reply}
              </button>
            ))}
      </div>

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submitText();
        }}
      >
        <div className="flex-1">
          <Field label="Type instead (noisy room)">
            <input
              className="rms-input"
              value={text}
              maxLength={500}
              placeholder="e.g. one chicken biryani, no onion"
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
        </div>
        <Button type="submit" disabled={text.trim() === ''}>
          Send
        </Button>
      </form>

      <div>
        <p className="rms-label">Allergies (sent to the kitchen)</p>
        <div className="flex flex-wrap gap-2">
          {ALLERGENS.map((allergen) => {
            const active = allergens.includes(allergen);
            return (
              <button
                key={allergen}
                type="button"
                className="rms-chip"
                aria-pressed={active}
                onClick={() => {
                  const next = active
                    ? allergens.filter((value) => value !== allergen)
                    : [...allergens, allergen];
                  setAllergens(next);
                  clientRef.current?.setAllergens(next);
                }}
              >
                {allergen}
              </button>
            );
          })}
        </div>
      </div>

      <Card className="space-y-2 p-4">
        <div className="flex items-center justify-between">
          <p className="m-0 font-semibold">Voice order</p>
          <Badge tone={cart && cart.items.length > 0 ? 'ok' : 'neutral'}>
            {cart?.items.length ?? 0} item{(cart?.items.length ?? 0) === 1 ? '' : 's'}
          </Badge>
        </div>
        {!cart || cart.items.length === 0 ? (
          <p className="m-0 text-sm text-muted">
            Nothing yet. Say “I would like a chicken biryani”, or tap the mic.
          </p>
        ) : (
          <>
            <ul className="m-0 list-none space-y-2 p-0">
              {cart.items.map((line) => (
                <li key={line.line_id} className="flex items-start justify-between gap-2 text-sm">
                  <span>
                    <span className="font-semibold">
                      {line.qty} x {line.name}
                    </span>
                    {line.modifiers.length > 0 ? (
                      <span className="block text-xs text-muted">
                        {line.modifiers.map((modifier) => modifier.name).join(' · ')}
                      </span>
                    ) : null}
                    {line.notes ? (
                      <span className="block text-xs text-muted">"{line.notes}"</span>
                    ) : null}
                  </span>
                  <span>{formatMoney(line.unit_price)}</span>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between border-t border-line pt-2 text-sm font-semibold">
              <span>Total</span>
              <span>{formatMoney(cart.totals.total)}</span>
            </div>
            {connected ? (
              <Button size="lg" className="w-full" onClick={() => clientRef.current?.checkout()}>
                Place this order
              </Button>
            ) : (
              <Button size="lg" className="w-full" onClick={onCart}>
                Review and place your order
              </Button>
            )}
            <p className="m-0 text-xs text-muted">
              The waiter repeats the order before sending it to the kitchen.
            </p>
          </>
        )}
      </Card>
    </div>
  );
}
