import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'Who is the best bowler?',
  "What's the required run rate?",
  'How many sixes so far?',
  'Who is at the crease?',
  'Who will win?',
];

const SOURCE_LABEL = {
  ai: ['AI', 'Written by AI, every number checked against the match data'],
  rules: ['DATA', 'Computed directly from the ball-by-ball data'],
  refusal: ['NOT IN DATA', "The match data can't answer this, so we won't guess"],
};

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export function Ask() {
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const recRef = useRef(null);
  const endRef = useRef(null);

  // Braces matter: newer Chromium returns a Promise from scrollIntoView, and an
  // effect must return nothing or a cleanup function.
  useEffect(() => {
    if (items.length) endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [items]);

  async function ask(question) {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setQ('');
    const id = Date.now();
    setItems((it) => [...it, { id, q: text, pending: true }]);
    try {
      const r = await api('/api/matches/demo/ask', { method: 'POST', body: { question: text } });
      setItems((it) => it.map((x) => (x.id === id ? { ...x, pending: false, ...r } : x)));
      if (speak && 'speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(r.answer);
        u.lang = 'en-IN';
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      }
    } catch (e) {
      setItems((it) => it.map((x) => (x.id === id ? { ...x, pending: false, error: e.message } : x)));
    } finally {
      setBusy(false);
    }
  }

  function toggleMic() {
    if (!Recognition) return;
    if (listening) return recRef.current?.stop();
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const transcript = Array.from(e.results).map((r) => r[0].transcript).join(' ');
      setQ(transcript);
      if (e.results[e.results.length - 1].isFinal) {
        ask(transcript);
        setSpeak(true);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  }

  return (
    <section className="card" aria-labelledby="ask-heading">
      <h2 id="ask-heading">Ask the match</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Answers come only from this match's ball-by-ball data. If the data can't answer, it says so.
      </p>
      <div className="suggestions">
        {SUGGESTIONS.map((s) => (
          <button key={s} className="suggestion" onClick={() => ask(s)} disabled={busy}>
            {s}
          </button>
        ))}
      </div>

      <div className="qa" aria-live="polite">
        {items.length === 0 && (
          <div className="empty">
            <div className="big" aria-hidden="true">🎙️</div>
            Tap a question, type one, or use the mic.
          </div>
        )}
        {items.map((it) => (
          <div key={it.id} style={{ display: 'grid', gap: 6 }}>
            <div className="q">{it.q}</div>
            <div className="a">
              {it.pending ? (
                <span className="muted">Checking the scorecard...</span>
              ) : it.error ? (
                <span className="error-text">{it.error}</span>
              ) : (
                <>
                  <div>{it.answer}</div>
                  <div className="src">
                    <span className={`src-badge ${it.source}`}>{SOURCE_LABEL[it.source]?.[0]}</span>
                    <span>
                      {SOURCE_LABEL[it.source]?.[1]}
                      {it.asOfSeq ? ` · as of ball #${it.asOfSeq}` : ''}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form
        className="composer"
        style={{ marginTop: 14 }}
        onSubmit={(e) => {
          e.preventDefault();
          ask(q);
        }}
      >
        <label htmlFor="ask-input" className="sr-only">
          Your question
        </label>
        <input
          id="ask-input"
          className="input"
          value={q}
          maxLength={300}
          placeholder="e.g. How many extras have they bowled?"
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
        {Recognition && (
          <button
            type="button"
            className={`btn icon mic ${listening ? 'on' : ''}`}
            aria-pressed={listening}
            aria-label={listening ? 'Stop listening' : 'Ask with your voice'}
            title="Ask with your voice"
            onClick={toggleMic}
          >
            🎤
          </button>
        )}
        <button className="btn primary" disabled={busy || q.trim().length < 2}>
          Ask
        </button>
      </form>
      {'speechSynthesis' in window && (
        <label className="row muted" style={{ marginTop: 10, fontSize: 13 }}>
          <input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} /> Read answers aloud
        </label>
      )}
    </section>
  );
}
