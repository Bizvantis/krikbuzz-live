import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';

const MAX = 280;

export function Chat({ messages, user, onLogin }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [cooldown, setCooldown] = useState(0);
  const listRef = useRef(null);
  const stickRef = useRef(true);

  // Keep scrolled to the bottom unless the fan scrolled up to read.
  useEffect(() => {
    const el = listRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, error]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function send(e) {
    e.preventDefault();
    if (!user) return onLogin();
    const value = text.trim();
    if (!value || sending || cooldown) return;
    setSending(true);
    setError(null);
    try {
      await api('/api/matches/demo/chat', { method: 'POST', body: { text: value } });
      setText('');
      stickRef.current = true;
    } catch (err) {
      if (err.status === 429) {
        setCooldown(err.body?.retryAfter ?? 5);
        setError({ kind: 'warn', text: `${err.message}.` });
      } else if (err.status === 422) {
        setError({ kind: 'bad', text: `Blocked by moderation: ${err.body?.reason ?? 'this breaks the chat rules'}` });
      } else {
        setError({ kind: 'bad', text: err.message });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card chat-box" aria-labelledby="chat-heading">
      <h2 id="chat-heading">Fan chat</h2>
      <div
        className="messages"
        ref={listRef}
        role="log"
        aria-live="polite"
        aria-label="Chat messages"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {messages.length === 0 ? (
          <div className="empty">
            <div className="big" aria-hidden="true">💬</div>
            Quiet in the stands. Start the banter!
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`msg ${user && m.user.id === user.id ? 'mine' : ''}`}>
              <div className="from">{m.user.name}</div>
              <div>{m.text}</div>
            </div>
          ))
        )}
      </div>
      {error && (
        <div className={`notice ${error.kind}`} role="alert" style={{ marginBottom: 8 }}>
          {error.text}
          {cooldown > 0 && ` Try again in ${cooldown}s.`}
        </div>
      )}
      {user ? (
        <form className="composer" onSubmit={send}>
          <label htmlFor="chat-input" className="sr-only">
            Message
          </label>
          <input
            id="chat-input"
            className="input"
            value={text}
            maxLength={MAX}
            placeholder={cooldown ? `Slow down... ${cooldown}s` : 'Say something to the stands'}
            onChange={(e) => setText(e.target.value)}
            autoComplete="off"
          />
          <button className="btn primary" disabled={sending || !text.trim() || cooldown > 0}>
            {sending ? 'Checking...' : 'Send'}
          </button>
        </form>
      ) : (
        <div className="composer">
          <button className="btn primary" style={{ flex: 1 }} onClick={onLogin}>
            Log in to chat
          </button>
        </div>
      )}
      {user && (
        <div className="counter num" aria-hidden="true">
          {text.length}/{MAX} · 5 messages per 10 s · AI-moderated
        </div>
      )}
    </section>
  );
}
