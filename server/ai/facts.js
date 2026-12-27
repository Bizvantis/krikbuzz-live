// Builds the "fact sheet": everything the AI is allowed to know about the match,
// computed by plain code from the ball log. Leaders (top scorer, best bowler...)
// are precomputed here, because picking a maximum or breaking a tie is exactly
// the kind of arithmetic an LLM gets wrong.
import { bowlerFigures, extrasTotal, formatOvers, runRate, strikeRate } from '../../shared/engine.js';

function battingCard(inn) {
  return inn.batters.map((b) => ({
    name: b.name,
    runs: b.runs,
    balls: b.balls,
    fours: b.fours,
    sixes: b.sixes,
    strikeRate: strikeRate(b),
    status: b.out ? b.howOut : inn.complete ? 'not out' : b.name === inn.striker ? 'batting (on strike)' : 'batting',
  }));
}

function bowlingCard(inn) {
  return inn.bowlers.map((b) => {
    const f = bowlerFigures(b);
    return { name: b.name, overs: f.overs, maidens: b.maidens, runs: b.runs, wickets: b.wickets, economy: f.economy, wides: b.wides, noBalls: b.noBalls, dotBalls: b.dots };
  });
}

/** Leaders with ties kept, so "who is top scorer" can name everyone tied. */
function leaders(list, key, tieKey, tieLowerIsBetter = true) {
  if (!list.length) return null;
  const best = Math.max(...list.map((x) => x[key]));
  if (best <= 0) return null;
  let top = list.filter((x) => x[key] === best);
  if (tieKey) {
    const t = tieLowerIsBetter ? Math.min(...top.map((x) => x[tieKey])) : Math.max(...top.map((x) => x[tieKey]));
    top = top.filter((x) => x[tieKey] === t);
  }
  return top;
}

export function inningsFacts(state, inn) {
  const team = state.teams[inn.battingTeam];
  const bowlingTeam = state.teams[inn.bowlingTeam];
  const batting = battingCard(inn);
  const bowling = bowlingCard(inn);
  const facts = {
    innings: inn.number,
    battingTeam: team.name,
    bowlingTeam: bowlingTeam.name,
    status: inn.complete ? 'complete' : 'in progress',
    score: `${inn.runs}/${inn.wickets}`,
    runs: inn.runs,
    wickets: inn.wickets,
    overs: formatOvers(inn.legalBalls),
    runRate: runRate(inn.runs, inn.legalBalls),
    extras: { total: extrasTotal(inn.extras), wides: inn.extras.wd, noBalls: inn.extras.nb, legByes: inn.extras.lb, byes: inn.extras.b },
    totalFours: batting.reduce((s, b) => s + b.fours, 0),
    totalSixes: batting.reduce((s, b) => s + b.sixes, 0),
    batting,
    bowling,
    fallOfWickets: inn.fow.map((f) => `${f.runs}-${f.wicket} (${f.player}, ${f.overs} ov)`),
    runsPerOver: inn.overs.map((o) => ({ over: o.over + 1, runs: o.runs, wickets: o.wickets, bowler: o.bowler })),
    topScorer: leaders(batting, 'runs', 'balls')?.map((b) => `${b.name} ${b.runs} (${b.balls} balls)`) ?? null,
    bestBowler: leaders(bowling.map((b) => ({ ...b, runsConceded: b.runs })), 'wickets', 'runsConceded')?.map((b) => `${b.name} ${b.wickets}/${b.runs} (${b.overs} ov)`) ?? null,
    mostSixes: leaders(batting, 'sixes')?.map((b) => `${b.name} ${b.sixes}`) ?? null,
    mostFours: leaders(batting, 'fours')?.map((b) => `${b.name} ${b.fours}`) ?? null,
  };
  if (!inn.complete) {
    facts.atTheCrease = {
      striker: batting.find((b) => b.name === inn.striker),
      nonStriker: batting.find((b) => b.name === inn.nonStriker),
      partnership: `${inn.partnership.runs} runs off ${inn.partnership.balls} balls`,
    };
    const ballsLeft = state.maxOvers * 6 - inn.legalBalls;
    facts.remaining = { overs: formatOvers(ballsLeft), balls: ballsLeft, wicketsInHand: 10 - inn.wickets };
    const current = inn.overs[inn.overs.length - 1];
    if (current) facts.currentBowler = current.complete ? null : current.bowler;
  }
  if (inn.number === 2 && state.target) {
    const ballsLeft = state.maxOvers * 6 - inn.legalBalls;
    const need = Math.max(0, state.target - inn.runs);
    facts.chase = {
      target: state.target,
      runsNeeded: need,
      ballsLeft,
      requiredRunRate: ballsLeft > 0 ? Math.round((need * 600) / ballsLeft) / 100 : null,
    };
  }
  return facts;
}

/** Fact sheet for the whole current game (plus the previous result). */
export function matchFacts(state, { previousResult = null, recentBalls = [] } = {}) {
  const facts = {
    match: `${state.teams[0].name} vs ${state.teams[1].name}`,
    format: `${state.maxOvers} overs per side`,
    venue: state.venue,
    toss: state.toss,
    squads: Object.fromEntries(state.teams.map((t) => [t.name, t.players.map((p) => p.name)])),
    gameNumber: state.game,
    status: state.status === 'complete' ? `complete: ${state.result}` : `live, innings ${state.innings.length}`,
    innings: state.innings
      .filter((inn) => inn.legalBalls > 0 || inn.complete || inn.number === 1)
      .map((inn) => inningsFacts(state, inn)),
    lastBalls: recentBalls.slice(-6).map((b) => `${b.over}.${b.ball} ${b.bowler} to ${b.batter}: ${b.label}${b.wicket ? ` (${b.wicket.playerOut} out, ${b.wicket.kind})` : ''}`),
  };
  if (previousResult) facts.previousGame = previousResult;
  return facts;
}
