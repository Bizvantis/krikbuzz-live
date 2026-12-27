import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { VerifyFeed } from './VerifyFeed.jsx';

function aiState(ai) {
  if (!ai.enabled) return 'off (rules only)';
  if (ai.missingModels.length) return 'model not available';
  return ai.pausedModels.length ? 'resting (using fallbacks)' : 'on';
}

/** Live view of /api/stats: proves the realtime and AI claims while you watch. */
export function SystemPanel({ conn, latestSeq, onDrop }) {
  const [s, setS] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api('/api/stats')
        .then((d) => alive && (setS(d), setError(null)))
        .catch((e) => alive && setError(e.message));
    load();
    const t = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const stat = (k, v) => (
    <div className="stat">
      <div className="k">{k}</div>
      <div className="v num">{v ?? '-'}</div>
    </div>
  );

  return (
    <section className="card" aria-labelledby="sys-heading">
      <h2 id="sys-heading">Under the hood</h2>
      <div className="notice" style={{ marginBottom: 12 }}>
        <b>Try the reconnect:</b> drop your connection for 8 seconds. When it comes back, the server replays every ball you missed, in order,
        before the live ones.
        <div style={{ marginTop: 10 }}>
          <button className="btn small primary" onClick={onDrop} disabled={conn !== 'live'}>
            Drop my connection for 8 s
          </button>
        </div>
      </div>
      <VerifyFeed />
      {error && <p className="error-text">{error}</p>}
      {!s ? (
        <div className="skeleton" style={{ height: 160 }} />
      ) : (
        <div className="stats-grid">
          {stat('Your last seq', latestSeq)}
          {stat('Server latest seq', s.latestSeq)}
          {stat('Watching (all instances)', s.watching)}
          {stat('Sockets here', s.socketsOnThisInstance)}
          {stat('Instance', s.instance)}
          {stat('Fan-out bus', s.bus)}
          {stat('Simulator leader', s.leader ? 'this instance' : 'another instance')}
          {stat('Ball interval', `${s.ballMs} ms`)}
          {stat('Balls replayed', s.realtime.replayedBalls)}
          {stat('Slow sockets dropped', s.realtime.slowConsumersDropped)}
          {stat('AI', aiState(s.ai))}
          {stat('AI p50 latency', s.ai.p50LatencyMs ? `${s.ai.p50LatencyMs} ms` : '-')}
          {stat('AI commentary lines', s.ai.commentary.generated)}
          {stat('Commentary dropped (backlog)', s.ai.commentary.dropped)}
          {stat('Answers: AI / rules / refused', `${s.ai.ask.ai} / ${s.ai.ask.rules} / ${s.ai.ask.refused}`)}
          {stat('AI answers rejected by guard', s.ai.ask.guardRejected)}
          {stat('Chat blocked: filter / AI', `${s.ai.moderation.blockedLocal} / ${s.ai.moderation.blockedAi}`)}
          {stat('Uptime', `${Math.floor(s.uptimeSec / 60)} min`)}
        </div>
      )}
    </section>
  );
}
