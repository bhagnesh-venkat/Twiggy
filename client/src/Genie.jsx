import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from './api.js';
import { applyEvent, fromTranscript, uid, CART_TOOLS, TERMINAL } from './chatState.js';
import { RichText } from './markdown.jsx';
import ToolTrace from './ToolTrace.jsx';
import PreviewCard from './PreviewCard.jsx';
import CartPanel from './CartPanel.jsx';
import OrdersPanel from './OrdersPanel.jsx';
import { getRecognitionClass, canSpeak, speak, stopSpeaking, VOICE_ERRORS, loadSetting, saveSetting } from './voice.js';

const SUGGESTIONS = [
  'Something spicy under ₹300 that arrives in 30 minutes',
  'A light lunch',
  'Chicken biryani for two',
  'A dessert under ₹150',
  'Kuch teekha chahiye, 300 ke andar',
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

  // ---- voice ----
  const Recognition = getRecognitionClass(); // null where the browser has no speech recognition
  const recRef = useRef(null);
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState('');
  const [speakOut, setSpeakOut] = useState(() => loadSetting('twiggy_voice_out', '0') === '1');
  const [voiceLang, setVoiceLang] = useState(() => loadSetting('twiggy_voice_lang', 'en-IN'));
  // Callbacks fired by the browser later must see the LATEST values, not the ones from when the mic was tapped.
  const latest = useRef({});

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

  // Stop listening and talking when the customer leaves.
  useEffect(() => () => { recRef.current?.abort?.(); stopSpeaking(); }, []);

  async function send(text) {
    const message = text.trim();
    if (!message || busy || !ready) return;
    setInput('');
    setVoiceNote('');
    stopSpeaking();
    setBusy(true);
    let spoken = '';
    const botId = uid();
    setMessages((m) => [...m, { id: uid(), role: 'user', text: message, tools: [] }, { id: botId, role: 'assistant', text: '', tools: [], streaming: true }]);
    const update = (fn) => setMessages((m) => m.map((x) => (x.id === botId ? fn(x) : x)));

    try {
      await streamChat({ sessionId, message }, (event, data) => {
        if (event === 'text') spoken += data.delta;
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
      if (latest.current.speakOut && spoken) speak(spoken); // read the reply aloud if the customer asked for that
    }
  }

  latest.current = { send, pending, speakOut };

  function toggleMic() {
    if (listening) { recRef.current?.stop(); return; }
    stopSpeaking();
    const rec = new Recognition();
    rec.lang = voiceLang;
    rec.interimResults = true; // show words as they are recognised
    rec.continuous = false;
    let heard = '';
    rec.onresult = (e) => {
      const results = Array.from(e.results);
      const text = results.map((r) => r[0].transcript).join(' ').trim();
      setInput(text);
      if (results[results.length - 1]?.isFinal) heard = text;
    };
    rec.onerror = (e) => setVoiceNote(VOICE_ERRORS[e.error] ?? 'Voice input failed. You can type instead.');
    rec.onend = () => {
      setListening(false);
      recRef.current = null;
      if (!heard) return;
      // SAFETY: while an order is waiting for a yes, a spoken answer is never sent by itself.
      // A misheard word or background noise must not be able to place an order.
      if (latest.current.pending) setVoiceNote('Heard you. Tap Send to confirm. A spoken answer is not sent automatically while an order is waiting.');
      else latest.current.send(heard);
    };
    setVoiceNote('');
    recRef.current = rec;
    setListening(true);
    rec.start();
  }

  const toggleSpeakOut = (on) => {
    setSpeakOut(on);
    saveSetting('twiggy_voice_out', on ? '1' : '0');
    if (!on) stopSpeaking();
  };
  const changeLang = (lang) => { setVoiceLang(lang); saveSetting('twiggy_voice_lang', lang); };

  const newChat = () => {
    if (busy) return;
    stopSpeaking();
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
            {Recognition && (
              <button
                type="button"
                className={`mic ${listening ? 'on' : ''}`}
                onClick={toggleMic}
                disabled={busy || !ready}
                aria-pressed={listening}
                aria-label={listening ? 'Stop listening' : 'Speak your request'}
                title={listening ? 'Stop listening' : 'Speak your request'}
              >{listening ? '■' : '🎤'}</button>
            )}
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              placeholder={listening ? 'Listening…' : 'Ask Genie for food…'}
              aria-label="Message to Genie"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={1000}
            />
            <button className="primary" type="submit" disabled={busy || !ready || !input.trim()}>Send</button>
          </form>

          <div className="voicebar">
            {Recognition ? (
              <label className="small muted">Speak in{' '}
                <select value={voiceLang} onChange={(e) => changeLang(e.target.value)} aria-label="Language for voice input">
                  <option value="en-IN">English or Hinglish</option>
                  <option value="hi-IN">हिन्दी</option>
                </select>
              </label>
            ) : (
              <span className="small muted">Voice input works in Chrome, Edge and Safari.</span>
            )}
            {canSpeak() && (
              <label className="check small">
                <input type="checkbox" checked={speakOut} onChange={(e) => toggleSpeakOut(e.target.checked)} /> Read replies aloud
              </label>
            )}
            {voiceNote && <span className="small voicenote" role="status">{voiceNote}</span>}
          </div>
        </section>

        <aside className={`side ${sideOpen ? 'open' : ''}`}>
          <CartPanel cart={cart} budget={user.budget} />
          <OrdersPanel orders={orders} />
        </aside>
      </main>
    </div>
  );
}
