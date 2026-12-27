import { useMemo, useState } from 'react';
import { battingOrders, positionAfter, whatIf } from '@shared/winprob.js';

const OUTCOMES = [
  ['0', 'Dot'],
  ['1', 'Single'],
  ['4', 'Four'],
  ['6', 'Six'],
  ['W', 'Wicket'],
];

/** "What if the next ball is a six?" Worked out on the fan's device, only when they ask. */
export function WhatIf({ state, lastBall }) {
  const [outcome, setOutcome] = useState(null);
  const live = state.status !== 'complete' && lastBall?.game === state.game;
  const inn = state.innings[state.innings.length - 1];
  const team = state.teams[inn.battingTeam];

  const swing = useMemo(() => {
    if (!outcome || !live) return null;
    return whatIf({ position: positionAfter(lastBall), outcome, orders: battingOrders(state), maxBalls: state.maxOvers * 6, seed: lastBall.seq });
  }, [outcome, live, lastBall?.seq]);

  if (!live) return null;
  // Same rounding as the worm: never a flat 0% or 100% while the game is on.
  const pct = (p) => Math.min(99, Math.max(1, Math.round(p * 100)));
  const diff = swing ? pct(swing.then) - pct(swing.now) : 0;

  return (
    <div className="whatif" role="group" aria-labelledby="whatif-label">
      <div id="whatif-label" className="whatif-label">What if the next ball is a…</div>
      <div className="whatif-row">
        {OUTCOMES.map(([key, label]) => (
          <button key={key} className="suggestion" aria-pressed={outcome === key} onClick={() => setOutcome(outcome === key ? null : key)}>
            {label}
          </button>
        ))}
      </div>
      {swing && (
        <p className="whatif-out num" role="status">
          {team.short} {pct(swing.now)}% → <strong>{pct(swing.then)}%</strong>{' '}
          <span className={diff > 0 ? 'up' : diff < 0 ? 'down' : ''}>
            {diff === 0 ? 'no real change' : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)} points`}
          </span>
        </p>
      )}
    </div>
  );
}
