import { useState } from 'react';
import { api } from '../lib/api.js';

const FORCE = [
  ['W', 'Wicket'],
  ['6', 'Six'],
  ['4', 'Four'],
  ['0', 'Dot'],
  ['wd', 'Wide'],
  ['nb', 'No-ball'],
];

export function Admin({ notify }) {
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState(null);

  async function run(body, label) {
    setBusy(true);
    try {
      const r = await api('/api/matches/demo/simulate', { method: 'POST', body });
      setLast({ label, r });
      notify(`${label}: done`, 'good');
    } catch (e) {
      notify(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="admin-heading">
      <h2 id="admin-heading">Control room (admin only)</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        The server checks your admin role on every call. Fans get HTTP 403 here.
      </p>
      <h3>Force the next ball</h3>
      <div className="row">
        {FORCE.map(([k, l]) => (
          <button key={k} className="btn small" disabled={busy} onClick={() => run({ action: 'force', outcome: k }, `Forced ${l}`)}>
            {l}
          </button>
        ))}
      </div>
      <h3 style={{ marginTop: 16 }}>Match flow</h3>
      <div className="row">
        <button className="btn small" disabled={busy} onClick={() => run({ action: 'bowl' }, 'Bowled one ball')}>
          Bowl now
        </button>
        <button className="btn small" disabled={busy} onClick={() => run({ action: 'burst', balls: 30 }, 'Fast-forward 30 balls')}>
          Fast-forward 30 balls
        </button>
        <button className="btn small" disabled={busy} onClick={() => run({ action: 'pause', seconds: 20 }, 'Paused 20 s')}>
          Pause 20 s
        </button>
        <button className="btn small" disabled={busy} onClick={() => run({ action: 'resume' }, 'Resumed')}>
          Resume
        </button>
      </div>
      {last && (
        <pre className="notice" style={{ marginTop: 14, overflowX: 'auto', fontSize: 12 }}>
          {JSON.stringify(last.r.ball ? { seq: last.r.ball.seq, label: last.r.ball.label, score: last.r.ball.score } : last.r, null, 2)}
        </pre>
      )}
    </section>
  );
}
