import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from './api.js';
import { applyEvent, fromTranscript, uid, CART_TOOLS, TERMINAL } from './chatState.js';
import { RichText } from './markdown.jsx';
import ToolTrace from './ToolTrace.jsx';
import PreviewCard from './PreviewCard.jsx';
import CartPanel from './CartPanel.jsx';
import OrdersPanel from './OrdersPanel.jsx';

const SUGGESTIONS = [
  'Something spicy under ₹300 that arrives in 30 minutes',
  'A light lunch',
  'Chicken biryani for two',
  'A dessert under ₹150',
];

// The exact words of the confirm button. Genie's server only accepts a plain "yes" as a go-ahead.
const CONFIRM_TEXT = 'Yes, place the order';

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const formatTiming = (t) =>
  `${seconds(t.total_ms)} · AI ${seconds(t.llm_ms)} (${t.llm_calls} call${t.llm_calls === 1 ? '' : 's'}) · tools ${seconds(t.tool_ms)}`;

function Message({ msg }) {
  if (msg.role === 'user') return <div className="msg user"><div className="bubble">{msg.text}</div></div>;
  const waiting = msg.streaming && !msg.text && msg.tools.length === 0;
  return (
    <div className="msg bot">
      <div className="bubble">
        <ToolTrace tools={msg.tools} />
        {waiting && <span className="typing" aria-label="Genie is thinking"><i /><i /><i /></span>}
        {msg.status && <p className="muted small" role="status">{msg.status}</p>}
        {msg.text && <RichText text={msg.text} />}
        {msg.preview && <PreviewCard preview={msg.preview} />}
        {msg.error && <p className="error" role="alert">{msg.error}</p>}
        {msg.timing && <p className="timing" title="Where the time went">{formatTiming(msg.timing)}</p>}
      </div>
    </div>
  );
}

export default function Genie({ user, onLogout }) {
  const [messages, setMessages] = useState([]);
  const [sessionId, setSessionId] = useState(null);
  const [cart, setCart] = useState(null);
  const [orders, setOrders] = useState([]);
  const [pending, setPending] = useState(null); // a previewed order waiting for the customer's yes
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false); // false until the saved conversation has been loaded
  const [input, setInput] = useState('');
  const [sideOpen, setSideOpen] = useState(false);
  const endRef = useRef(null);
  const inputRef = useRef(null);

  const refreshOrders = () => api('/api/orders').then(setOrders).catch(() => {});

  // On load: restore the last conversation, the cart and the orders.
  useEffect(() => {
    (async () => {
      try {
        const [latest, c, o] = await Promise.all([api('/api/genie/sessions/latest'), api('/api/cart'), api('/api/orders')]);
        // Never overwrite anything the customer has already started typing or sending.
        setSessionId((prev) => prev ?? latest.session_id);
        setMessages((prev) => (prev.length ? prev : fromTranscript(latest.messages)));
        setCart(c);
        setOrders(o);
      } catch (err) {
        if (err.status === 401) onLogout();
      } finally {
        setReady(true);
      }
    })();
  }, []);

  // While any order is still on its way, check its status every few seconds.
  const active = orders.some((o) => !TERMINAL.has(o.status));
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(refreshOrders, 3000);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, pending]);

  async function send(text) {
    const message = text.trim();
    if (!message || busy || !ready) return;
    setInput('');
    setBusy(true);
    const botId = uid();
    setMessages((m) => [...m, { id: uid(), role: 'user', text: message, tools: [] }, { id: botId, role: 'assistant', text: '', tools: [], streaming: true }]);
    const update = (fn) => setMessages((m) => m.map((x) => (x.id === botId ? fn(x) : x)));

    try {
      await streamChat({ sessionId, message }, (event, data) => {
        if (event === 'session') setSessionId(data.session_id);
        else if (event === 'cart') setCart(data);
        else if (event === 'preview') setPending(data);
        else if (event === 'order') { setPending(null); setCart(null); refreshOrders(); } // the order emptied the cart
        else if (event === 'tool_result' && data.ok && CART_TOOLS.has(data.name)) setPending(null);
        update((msg) => applyEvent(msg, event, data));
      });
    } catch (err) {
      if (err.status === 401) { onLogout(); return; }
      update((msg) => ({ ...msg, error: err.message || 'Could not reach Genie. Please try again.' }));
    } finally {
      update((msg) => ({ ...msg, streaming: false }));
      setBusy(false);
      refreshOrders();
    }
  }

  const newChat = () => {
    if (busy) return;
    setSessionId(null);
    setMessages([]);
    setPending(null);
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  };

  const cartCount = cart?.item_count ?? 0;

  return (
    <div className="app">
      <header className="top">
        <div className="brand">Twiggy <span className="accent">Genie</span></div>
        <div className="chip" title="Genie always follows this profile">
          {user.diet} · {user.allergens.length ? `no ${user.allergens.join(', ').replaceAll('_', ' ')}` : 'no allergens'} · {user.city} · ₹{user.budget}
        </div>
        <div className="actions">
          <button className="ghost side-toggle" onClick={() => setSideOpen((v) => !v)}>Cart{cartCount ? ` (${cartCount})` : ''} &amp; orders</button>
          <button className="ghost" onClick={newChat} disabled={busy}>New chat</button>
          <button className="ghost" onClick={onLogout}>Log out</button>
        </div>
      </header>

      <main className="layout">
        <section className="chat" aria-label="Chat with Genie">
          <div className="messages" aria-live="polite">
            {messages.length === 0 && (
              <div className="empty">
                <h2>What are you in the mood for{user.name ? `, ${user.name.split(' ')[0]}` : ''}?</h2>
                <p className="muted">Tell me in your own words. I will check your diet and allergens for you.</p>
                <div className="suggestions">
                  {SUGGESTIONS.map((s) => <button key={s} className="suggest" onClick={() => send(s)} disabled={busy || !ready}>{s}</button>)}
                </div>
              </div>
            )}
            {messages.map((m) => <Message key={m.id} msg={m} />)}
            <div ref={endRef} />
          </div>

          {pending && !busy && (
            <div className="confirmbar" role="group" aria-label="Confirm your order">
              <span>Ready to order: <strong>₹{pending.total}</strong> · about {pending.eta_minutes} min{pending.requires_acknowledgement ? ' · needs your extra confirmation' : ''}</span>
              <span className="grow" />
              <button className="primary" onClick={() => send(CONFIRM_TEXT)}>{CONFIRM_TEXT}</button>
              <button className="ghost" onClick={() => inputRef.current?.focus()}>Change something</button>
            </div>
          )}

          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              placeholder="Ask Genie for food…"
              aria-label="Message to Genie"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={1000}
            />
            <button className="primary" type="submit" disabled={busy || !ready || !input.trim()}>Send</button>
          </form>
        </section>

        <aside className={`side ${sideOpen ? 'open' : ''}`}>
          <CartPanel cart={cart} budget={user.budget} />
          <OrdersPanel orders={orders} />
        </aside>
      </main>
    </div>
  );
}
