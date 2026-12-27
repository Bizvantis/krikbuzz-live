import { useEffect, useRef, useState } from 'react';
import { GAMES, battingOrders, positionAfter, winProbability } from '@shared/winprob.js';
import { WhatIf } from './WhatIf.jsx';

/**
 * Win probability after every over, plus the latest ball. Computed here, on the
 * fan's own device (see shared/winprob.js), one point per tick so that filling
 * in the history after a page load never blocks scrolling.
 */
function useWorm(state, balls) {
  const cache = useRef(new Map()); // seq -> chance that the side batting first wins
  const [, redraw] = useState(0);
  const game = balls.filter((b) => b.game === state.game);
  const points = game.filter((b, i) => b.overEnd || i === game.length - 1);
  const missing = points.filter((b) => !cache.current.has(b.seq));
  const next = missing[missing.length - 1]; // newest first: the headline number matters most

  useEffect(() => {
    if (!next) return undefined;
    const timer = setTimeout(() => {
      const p = winProbability({ position: positionAfter(next), orders: battingOrders(state), maxBalls: state.maxOvers * 6, seed: next.seq });
      cache.current.set(next.seq, p);
      if (cache.current.size > 500) cache.current.delete(cache.current.keys().next().value);
      redraw((n) => n + 1);
    }, 0);
    return () => clearTimeout(timer);
  });

  return points
    .filter((b) => cache.current.has(b.seq))
    .map((b) => ({ x: (b.innings - 1) * state.maxOvers + b.score.legalBalls / 6, p: cache.current.get(b.seq), seq: b.seq }));
}

export function WinWorm({ state, balls }) {
  const worm = useWorm(state, balls);
  const first = state.teams[state.innings[0].battingTeam];
  const second = state.teams[state.innings[0].bowlingTeam];
  const now = worm.length ? worm[worm.length - 1].p : 0.5;
  // Never show a flat 0% or 100% while the game is still on.
  const pct = state.status === 'complete' ? Math.round(now * 100) : Math.min(99, Math.max(1, Math.round(now * 100)));

  const W = 320;
  const H = 96;
  const px = (x) => (x / (state.maxOvers * 2)) * W;
  const py = (p) => 6 + (1 - p) * (H - 12);
  const line = [{ x: 0, p: 0.5 }, ...worm].map((d, i) => `${i ? 'L' : 'M'}${px(d.x).toFixed(1)},${py(d.p).toFixed(1)}`).join('');
  const last = worm[worm.length - 1];

  return (
    <section className="card worm" aria-labelledby="worm-heading">
      <h3 id="worm-heading">Win probability</h3>
      <div className="worm-heads num">
        <span>
          <span className="swatch" style={{ background: first.color }} aria-hidden="true" /> {first.short} <strong>{pct}%</strong>
        </span>
        <span>
          <strong>{100 - pct}%</strong> {second.short} <span className="swatch" style={{ background: second.color }} aria-hidden="true" />
        </span>
      </div>
      <div className="worm-bar" aria-hidden="true" style={{ background: second.color }}>
        <div style={{ width: `${pct}%`, background: first.color }} />
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Win probability over the game. Now ${first.name} ${pct} percent, ${second.name} ${100 - pct} percent.`}>
        <line x1="0" x2={W} y1={py(0.5)} y2={py(0.5)} stroke="var(--line)" strokeDasharray="3 4" />
        <line x1={W / 2} x2={W / 2} y1="0" y2={H} stroke="var(--line)" />
        <text x="4" y="12" fontSize="9" fill="var(--faint)">{first.short} on top</text>
        <text x="4" y={H - 4} fontSize="9" fill="var(--faint)">{second.short} on top</text>
        <text x={W / 2 + 4} y={H - 4} fontSize="9" fill="var(--faint)">chase</text>
        <path d={line} fill="none" stroke="var(--text)" strokeWidth="2" strokeLinejoin="round" />
        {last && <circle cx={px(last.x)} cy={py(last.p)} r="4" fill={last.p >= 0.5 ? first.color : second.color} stroke="var(--text)" />}
      </svg>
      <p className="worm-note">A model estimate: your phone plays out the rest of the game {GAMES} times after every ball.</p>
      <WhatIf state={state} lastBall={balls[balls.length - 1]} />
    </section>
  );
}
