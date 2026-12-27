import { useState } from 'react';
import { bowlerFigures, formatOvers, strikeRate } from '@shared/engine.js';

export function Scorecard({ state }) {
  const [pick, setPick] = useState(null);
  const index = pick ?? state.innings.length - 1;
  const inn = state.innings[index];
  const team = state.teams[inn.battingTeam];
  const extras = inn.extras.wd + inn.extras.nb + inn.extras.lb + inn.extras.b;
  const yetToBat = inn.order.filter((n) => !inn.batters.some((b) => b.name === n));

  return (
    <div>
      {state.innings.length > 1 && (
        <div className="seg" role="group" aria-label="Choose innings">
          {state.innings.map((i, k) => (
            <button key={k} aria-pressed={k === index} onClick={() => setPick(k)}>
              {state.teams[i.battingTeam].short} innings
            </button>
          ))}
        </div>
      )}
      <p className="muted" style={{ marginTop: 0 }}>
        {state.toss}.
      </p>
      <div className="table-wrap">
        <table className="sc">
          <caption className="sr-only">{team.name} batting</caption>
          <thead>
            <tr>
              <th scope="col">Batter</th>
              <th scope="col">R</th>
              <th scope="col">B</th>
              <th scope="col">4s</th>
              <th scope="col">6s</th>
              <th scope="col">SR</th>
            </tr>
          </thead>
          <tbody className="num">
            {inn.batters.map((b) => (
              <tr key={b.name}>
                <td>
                  {b.name}
                  {!inn.complete && b.name === inn.striker && <span className="strike" title="On strike" aria-label="on strike"> *</span>}
                  <span className="dis">{b.out ? b.howOut : inn.complete ? 'not out' : 'batting'}</span>
                </td>
                <td>
                  <b>{b.runs}</b>
                </td>
                <td>{b.balls}</td>
                <td>{b.fours}</td>
                <td>{b.sixes}</td>
                <td>{strikeRate(b).toFixed(1)}</td>
              </tr>
            ))}
            <tr>
              <td>
                Extras
                <span className="dis">
                  wd {inn.extras.wd}, nb {inn.extras.nb}, lb {inn.extras.lb}, b {inn.extras.b}
                </span>
              </td>
              <td>
                <b>{extras}</b>
              </td>
              <td colSpan="4" />
            </tr>
            <tr>
              <td>
                <b>Total</b>
              </td>
              <td colSpan="5">
                <b>
                  {inn.runs}/{inn.wickets}
                </b>{' '}
                ({formatOvers(inn.legalBalls)} ov)
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {yetToBat.length > 0 && <p className="muted">Yet to bat: {yetToBat.join(', ')}</p>}
      {inn.fow.length > 0 && (
        <p className="muted num">
          <b>Fall of wickets:</b> {inn.fow.map((f) => `${f.runs}-${f.wicket} (${f.player}, ${f.overs})`).join(' · ')}
        </p>
      )}

      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table className="sc">
          <caption className="sr-only">{state.teams[inn.bowlingTeam].name} bowling</caption>
          <thead>
            <tr>
              <th scope="col">Bowler</th>
              <th scope="col">O</th>
              <th scope="col">M</th>
              <th scope="col">R</th>
              <th scope="col">W</th>
              <th scope="col">Econ</th>
            </tr>
          </thead>
          <tbody className="num">
            {inn.bowlers.length === 0 && (
              <tr>
                <td colSpan="6" className="muted">
                  No overs bowled yet.
                </td>
              </tr>
            )}
            {inn.bowlers.map((b) => {
              const f = bowlerFigures(b);
              return (
                <tr key={b.name}>
                  <td>{b.name}</td>
                  <td>{f.overs}</td>
                  <td>{b.maidens}</td>
                  <td>{b.runs}</td>
                  <td>
                    <b>{b.wickets}</b>
                  </td>
                  <td>{f.economy.toFixed(2)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
