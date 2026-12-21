import { bowlerFigures, currentInnings, formatOvers, runRate } from '@shared/engine.js';

export function chipClass(label) {
  if (label === 'W') return 'W';
  if (label === '4') return 'r4';
  if (label === '6') return 'r6';
  if (/wd|nb|lb|b/.test(label)) return 'ex';
  if (/^[123]$/.test(label)) return `r${label}`;
  return '';
}

export function Chip({ label }) {
  const spoken = label === '•' ? 'dot ball' : label === 'W' ? 'wicket' : label;
  return (
    <span className={`chip ${chipClass(label)}`} aria-label={spoken}>
      {label}
    </span>
  );
}

const FLASH_TEXT = { four: 'FOUR', six: 'SIX', wicket: 'WICKET' };

export function Scoreboard({ state, lastBall, flash, lastResult }) {
  const inn = currentInnings(state);
  // Between innings, show the innings that just finished until the chase starts.
  const shown = inn.overs.length === 0 && state.innings.length > 1 ? state.innings[state.innings.length - 2] : inn;
  const live = shown === inn;
  const team = state.teams[shown.battingTeam];
  const other = state.innings.find((i) => i !== shown);
  const lastOver = shown.overs[shown.overs.length - 1];
  const bowler = live && lastOver && !lastOver.complete ? shown.bowlers.find((b) => b.name === lastOver.bowler) : null;
  const striker = shown.batters.find((b) => b.name === shown.striker);
  const nonStriker = shown.batters.find((b) => b.name === shown.nonStriker);
  const chase = live && inn.number === 2 && state.target;
  const ballsLeft = state.maxOvers * 6 - inn.legalBalls;
  const need = chase ? Math.max(0, state.target - inn.runs) : 0;

  return (
    <section className="card scoreboard" aria-labelledby="score-heading">
      <h2 id="score-heading" className="sr-only">
        Live score
      </h2>
      <div className="meta">
        <span className="pill live">
          <span className="dot" aria-hidden="true" /> LIVE
        </span>
        <span>Game {state.game}</span>
        <span aria-hidden="true">·</span>
        <span>T{state.maxOvers}</span>
        <span aria-hidden="true">·</span>
        <span>{state.venue}</span>
      </div>

      <div className="teams">
        <div>
          <div className="team-name">
            <span className="swatch" style={{ background: team.color }} aria-hidden="true" />
            {team.name}
            {!live && <span className="pill">Innings {shown.number} done</span>}
          </div>
          <div className="big-score num" aria-label={`${shown.runs} for ${shown.wickets} in ${formatOvers(shown.legalBalls)} overs`}>
            {shown.runs}/{shown.wickets}
            <small>({formatOvers(shown.legalBalls)} ov)</small>
          </div>
        </div>
        <div className="rates num">
          <span>
            CRR <strong>{runRate(shown.runs, shown.legalBalls).toFixed(2)}</strong>
          </span>
          {chase && ballsLeft > 0 && (
            <span>
              RRR <strong>{((need * 6) / ballsLeft).toFixed(2)}</strong>
            </span>
          )}
        </div>
      </div>

      {chase && state.status !== 'complete' && (
        <div className="chase num">
          {team.short} need {need} from {ballsLeft} ball{ballsLeft === 1 ? '' : 's'} · Target {state.target}
        </div>
      )}
      {!live && state.target && state.status !== 'complete' && (
        <div className="chase num">
          {state.teams[inn.battingTeam].name} need {state.target} to win. Chase starts now.
        </div>
      )}
      {other && other.legalBalls > 0 && (
        <div className="other-innings num">
          {state.teams[other.battingTeam].short} {other.runs}/{other.wickets} ({formatOvers(other.legalBalls)} ov)
        </div>
      )}

      {live && state.status !== 'complete' && (
        <div className="crease">
          <div className="who">
            <div className="label">On strike</div>
            <div className="name">{striker?.name}</div>
            <div className="fig num">
              {striker?.runs} ({striker?.balls})
            </div>
          </div>
          <div className="who">
            <div className="label">Non-striker</div>
            <div className="name">{nonStriker?.name}</div>
            <div className="fig num">
              {nonStriker?.runs} ({nonStriker?.balls})
            </div>
          </div>
          {bowler && (
            <div className="who" style={{ gridColumn: '1 / -1' }}>
              <div className="label">Bowling</div>
              <div className="name">
                {bowler.name}{' '}
                <span className="fig num">
                  {bowler.wickets}-{bowler.runs} ({bowlerFigures(bowler).overs})
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {lastOver && (
        <div className="this-over" aria-label={`Over ${lastOver.over + 1}`}>
          <span className="label">{lastOver.complete ? `Over ${lastOver.over + 1}` : 'This over'}</span>
          {lastOver.balls.map((l, i) => (
            <Chip key={i} label={l} />
          ))}
          <span className="label num" style={{ marginLeft: 'auto' }}>
            {lastOver.runs} run{lastOver.runs === 1 ? '' : 's'}
          </span>
        </div>
      )}

      {state.status === 'complete' && <div className="result-banner">{state.result}. Next game starting...</div>}
      {state.status !== 'complete' && lastResult && state.innings[0].legalBalls < 6 && (
        <div className="other-innings">Last game: {lastResult}</div>
      )}

      {flash && (
        <div key={flash.id} className={`flash ${flash.kind}`} aria-hidden="true">
          {FLASH_TEXT[flash.kind]}
        </div>
      )}
      {lastBall && <span className="sr-only">Last ball sequence {lastBall.seq}</span>}
    </section>
  );
}

/** Manhattan chart: runs per over as bars, wickets as dots, innings 1 ghosted behind innings 2. */
export function Manhattan({ state }) {
  const max = state.maxOvers;
  const [i1, i2] = state.innings;
  const peak = Math.max(12, ...state.innings.flatMap((i) => i.overs.map((o) => o.runs)));
  const W = 320;
  const H = 120;
  const pad = 18;
  const slot = (W - pad) / max;
  const y = (r) => H - pad - (r / peak) * (H - pad - 8);

  const bars = (inn, cls, offset, width, opacity) =>
    inn?.overs.map((o) => (
      <g key={`${inn.number}-${o.over}`}>
        <rect
          x={pad + o.over * slot + offset}
          y={y(o.runs)}
          width={width}
          height={Math.max(1, H - pad - y(o.runs))}
          rx="2"
          fill={cls}
          opacity={opacity}
        >
          <title>{`Innings ${inn.number}, over ${o.over + 1}: ${o.runs} runs, ${o.wickets} wkts`}</title>
        </rect>
        {Array.from({ length: o.wickets }).map((_, k) => (
          <circle key={k} cx={pad + o.over * slot + offset + width / 2} cy={y(o.runs) - 6 - k * 8} r="3" fill="var(--wicket)" />
        ))}
      </g>
    ));

  return (
    <section className="card manhattan" aria-labelledby="manhattan-heading">
      <h3 id="manhattan-heading">Runs per over</h3>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Manhattan chart of runs per over">
        {[0, 6, 12, 18].filter((v) => v <= peak).map((v) => (
          <g key={v}>
            <line x1={pad} x2={W} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeDasharray="2 4" />
            <text x="0" y={y(v) + 4} fontSize="9" fill="var(--faint)">
              {v}
            </text>
          </g>
        ))}
        {bars(i1, state.teams[i1.battingTeam].color, slot * 0.12, slot * (i2?.overs.length ? 0.38 : 0.76), i2?.overs.length ? 0.55 : 0.95)}
        {bars(i2, state.teams[i2?.battingTeam ?? 0].color, slot * 0.5, slot * 0.38, 0.95)}
        {Array.from({ length: max }).map((_, k) => (
          <text key={k} x={pad + k * slot + slot / 2} y={H - 4} fontSize="9" textAnchor="middle" fill="var(--faint)">
            {k + 1}
          </text>
        ))}
      </svg>
      <div className="legend">
        {state.innings.map((inn) => (
          <span key={inn.number}>
            <span className="swatch" style={{ background: state.teams[inn.battingTeam].color }} />
            {state.teams[inn.battingTeam].short}
          </span>
        ))}
        <span>
          <span className="swatch" style={{ background: 'var(--wicket)', borderRadius: '50%' }} /> wicket
        </span>
      </div>
    </section>
  );
}
