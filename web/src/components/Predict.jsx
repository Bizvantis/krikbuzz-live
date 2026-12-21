import { useCallback, useEffect, useState } from 'react';
import { BUCKETS, currentInnings, predictionWindow } from '@shared/engine.js';
import { api } from '../lib/api.js';

const BUCKET_HINT = { '0-5': 'tight over', '6-10': 'steady', '11+': 'carnage' };

export function Predict({ state, lastBall, user, leaderboard, overEvent, onLogin, notify }) {
  const [mine, setMine] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [board, setBoard] = useState({ entries: leaderboard ?? [], me: null, loading: !leaderboard });

  const slot = predictionWindow(state, lastBall);
  const key = slot ? `${slot.game}-${slot.innings}-${slot.over}` : 'none';
  const existing = slot && mine.find((p) => p.game === slot.game && p.innings === slot.innings && p.over === slot.over);

  const loadMine = useCallback(async () => {
    if (!user) return setMine([]);
    try {
      const d = await api('/api/matches/demo/predictions/me');
      setMine(d.predictions);
    } catch {}
  }, [user]);

  const loadBoard = useCallback(async () => {
    try {
      const d = await api('/api/matches/demo/leaderboard');
      setBoard({ entries: d.entries, me: d.me, loading: false });
    } catch (e) {
      setBoard((b) => ({ ...b, loading: false, error: e.message }));
    }
  }, []);

  useEffect(() => {
    loadMine();
    loadBoard();
  }, [loadMine, loadBoard]);

  // Live leaderboard pushes from the server.
  useEffect(() => {
    if (leaderboard) setBoard((b) => ({ ...b, entries: leaderboard, loading: false }));
  }, [leaderboard]);

  // An over just finished: refresh my results and tell me how I did.
  useEffect(() => {
    if (!overEvent || !user) return;
    loadMine().then(() => {});
    loadBoard();
    const p = mine.find((x) => x.innings === overEvent.innings && x.over === overEvent.over && x.game === overEvent.game);
    if (p) {
      const pts = p.bucket === overEvent.bucket ? 10 : Math.abs(BUCKETS.indexOf(p.bucket) - BUCKETS.indexOf(overEvent.bucket)) === 1 ? 3 : 0;
      notify(`Over ${overEvent.over + 1} went for ${overEvent.runs} (${overEvent.bucket}). You picked ${p.bucket}: +${pts} pts`, pts ? 'good' : '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overEvent?.id]);

  useEffect(() => {
    setError(null);
  }, [key]);

  async function submit(bucket) {
    if (!user) return onLogin();
    setBusy(true);
    setError(null);
    try {
      await api('/api/matches/demo/predictions', { method: 'POST', body: { innings: slot.innings, over: slot.over, bucket } });
      notify(`Locked in ${bucket} for over ${slot.over + 1}`, 'good');
      await loadMine();
    } catch (e) {
      setError(e.message);
      loadMine();
    } finally {
      setBusy(false);
    }
  }

  const inn = currentInnings(state);
  const sameInnings = slot && slot.game === state.game && slot.innings === inn.number;
  const ballsIntoOver = sameInnings ? inn.legalBalls % 6 : 0;
  const overRunning = sameInnings && lastBall?.over === slot.over - 1 && lastBall?.innings === slot.innings && !lastBall?.overEnd;
  const ballsToLock = overRunning ? 6 - ballsIntoOver : 0;
  const scored = mine.filter((p) => p.status === 'scored');
  const total = scored.reduce((s, p) => s + p.points, 0);

  return (
    <div>
      <section className="card" aria-labelledby="predict-heading">
        {!slot ? (
          <div className="empty">No overs left to predict in this game. A new game starts right after.</div>
        ) : (
          <>
            <div className="predict-head">
              <div>
                <h2 id="predict-heading" style={{ marginBottom: 4 }}>
                  Predict the next over
                </h2>
                <div className="title">
                  {slot.game !== state.game ? 'Next game, ' : ''}
                  {slot.innings === 2 && inn.number === 1 ? 'Chase, ' : ''}Over {slot.over + 1}
                </div>
              </div>
              <div className="locknote num" aria-live="polite">
                {overRunning ? `Locks in ~${ballsToLock} ball${ballsToLock === 1 ? '' : 's'}` : 'Locks at the first ball'}
              </div>
            </div>
            {overRunning && (
              <div className="progress" aria-hidden="true">
                <span style={{ width: `${(ballsIntoOver / 6) * 100}%` }} />
              </div>
            )}
            <div className="buckets" role="group" aria-label="Runs in the over">
              {BUCKETS.map((b) => (
                <button
                  key={b}
                  className="bucket"
                  aria-pressed={existing?.bucket === b}
                  disabled={busy || !!existing}
                  onClick={() => submit(b)}
                >
                  <span className="num">{b}</span>
                  <small>{BUCKET_HINT[b]}</small>
                </button>
              ))}
            </div>
            <p className="locknote" style={{ margin: 0 }}>
              {existing
                ? `You picked ${existing.bucket}. One prediction per over, so it's locked in.`
                : user
                  ? 'Exact bucket: 10 pts. Neighbouring bucket: 3 pts.'
                  : 'Log in to predict. Exact bucket: 10 pts, neighbouring bucket: 3 pts.'}
            </p>
            {error && (
              <p className="error-text" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </section>

      {user && (
        <section className="card" aria-labelledby="mine-heading">
          <h3 id="mine-heading">
            Your predictions · <span className="num">{total} pts</span>
          </h3>
          {mine.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              No predictions yet this game. Pick a bucket above before the over starts.
            </p>
          ) : (
            <div className="my-preds">
              {[...mine].reverse().slice(0, 8).map((p) => (
                <div key={`${p.game}-${p.innings}-${p.over}`} className="my-pred num">
                  <span>
                    {p.game !== state.game ? `G${p.game} ` : ''}Inn {p.innings} · Over {p.over + 1} · <b>{p.bucket}</b>
                  </span>
                  {p.status === 'pending' && <span className="muted">pending</span>}
                  {p.status === 'void' && <span className="faint">void</span>}
                  {p.status === 'scored' && (
                    <span className={`pts p${p.points}`}>
                      {p.actualRuns} runs · +{p.points}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="card" aria-labelledby="lb-heading">
        <h3 id="lb-heading">Leaderboard</h3>
        {board.loading ? (
          <div className="skeleton" style={{ height: 120 }} />
        ) : board.error ? (
          <p className="error-text">Couldn't load the leaderboard. {board.error}</p>
        ) : board.entries.length === 0 ? (
          <div className="empty">
            <div className="big" aria-hidden="true">🏆</div>
            No scores yet. The first finished over puts names on the board.
          </div>
        ) : (
          <ol className="lb">
            {board.entries.map((e) => (
              <li key={e.userId} className={user && e.userId === user.id ? 'me' : ''}>
                <span className="rank num">{e.rank}</span>
                <span>
                  {e.name}
                  {user && e.userId === user.id ? ' (you)' : ''}
                  <span className="faint num" style={{ fontSize: 12, display: 'block' }}>
                    {e.exact} exact · {e.predictions} played
                  </span>
                </span>
                <span className="score num">{e.points}</span>
              </li>
            ))}
          </ol>
        )}
        {board.me && !board.entries.some((e) => e.userId === board.me.userId) && (
          <p className="muted num">
            You are #{board.me.rank} with {board.me.points} pts.
          </p>
        )}
      </section>
    </div>
  );
}
