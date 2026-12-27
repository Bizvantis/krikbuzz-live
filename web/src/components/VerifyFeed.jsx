import { useState } from 'react';
import { auditGame } from '@shared/audit.js';
import { gameSetup } from '@shared/teams.js';
import { api } from '../lib/api.js';

/** Download the raw ball log, re-score the game on this device, compare with the server. */
async function verify(matchId) {
  const snap = await api(`/api/matches/${matchId}`);
  const first = snap.balls[0]?.seq;
  if (!first) return { ok: true, balls: 0, problems: [] };
  const log = await api(`/api/matches/${matchId}/balls?since=${first - 1}`);
  // The match goes on while we fetch: compare at the snapshot's ball.
  const balls = log.balls.filter((b) => b.seq <= snap.latestSeq);
  return auditGame(gameSetup(snap.state.game, snap.state.maxOvers), balls, snap.state);
}

export function VerifyFeed({ matchId = 'demo' }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  async function run() {
    setBusy(true);
    try {
      setResult(await verify(matchId));
    } catch (e) {
      setResult({ error: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="notice" style={{ marginBottom: 12 }}>
      <b>Don't trust the score? Check it:</b> your device downloads this game's raw ball log, scores it again from ball one, and compares
      the result with the server's scorecard.
      <div style={{ marginTop: 10 }}>
        <button className="btn small primary" onClick={run} disabled={busy}>
          {busy ? 'Checking…' : 'Verify every ball'}
        </button>
      </div>
      <div role="status">
        {result?.error && <p className="error-text">{result.error}</p>}
        {result?.ok && result.balls === 0 && <p>The game is just starting. Try again after the first ball.</p>}
        {result?.ok && result.balls > 0 && (
          <p className="verify-ok">
            ✅ {result.balls} ball{result.balls === 1 ? '' : 's'} re-scored here (#{result.from} to #{result.to}): none missing, every score
            line matches, and the scorecard is identical to the server's.
          </p>
        )}
        {result && !result.ok && !result.error && (
          <ul className="error-text">
            {result.problems.slice(0, 5).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
