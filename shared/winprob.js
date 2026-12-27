// Live win probability by Monte Carlo: from the current score, play the rest of
// the game a few hundred times with the simulator's own ball model and count
// who wins. It runs in each fan's browser, so 100,000 fans cost the server
// nothing; the generator is seeded with the ball's seq, so they all see the
// same number.
import { outcomeWeights, pick, seededRng } from './ballModel.js';

const RUNS = { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 6: 6, W: 0, wd: 1, nb: 1, lb: 1, b: 1 };

/** Imagined games per estimate: about 3 points of error, quick enough for a cheap phone. */
export const GAMES = 250;

/** Play one innings to its end. `target` null = batting first. Returns the final total. */
function playOut({ runs, wickets, balls, order, maxBalls, target }, rng, tables) {
  while (balls < maxBalls && wickets < 10 && (target === null || runs < target)) {
    const skill = order[Math.min(10, wickets + (rng() < 0.5 ? 0 : 1))];
    const rate = target === null ? null : ((target - runs) * 6) / (maxBalls - balls);
    const progress = balls / maxBalls;
    // The weights only change between a few phases, so the tables are reused.
    const phase = progress < 0.3 ? 0 : progress > 0.75 ? 2 : 1;
    const chase = rate === null ? 0 : rate > 10 ? 3 : rate < 7 ? 1 : 2;
    const key = `${phase}${chase}${skill}`;
    const table = (tables[key] ??= Object.entries(outcomeWeights({ progress, skill, requiredRate: rate })));
    const outcome = pick(table, rng);
    runs += RUNS[outcome];
    if (outcome === 'W') wickets += 1;
    if (outcome !== 'wd' && outcome !== 'nb') balls += 1;
  }
  return runs;
}

/**
 * Chance (0..1) that the team batting FIRST wins, from a scoreboard position:
 * { innings, runs, wickets, balls, target }. A tie counts as half a win each.
 */
export function winProbability({ position: p, orders, maxBalls, seed, games = GAMES }) {
  const tables = {};
  let wins = 0;
  for (let i = 0; i < games; i++) {
    // Each imagined game has its own luck, and so does its chase. Two positions
    // compared at the same seed then meet the same luck, so the difference
    // between them is about the position, not the dice.
    const rng = seededRng(seed * 7919 + i * 2);
    const chaseRng = seededRng(seed * 7919 + i * 2 + 1);
    const now = { runs: p.runs, wickets: p.wickets, balls: p.balls, order: orders[p.innings - 1], maxBalls, target: p.target ?? null };
    const target = p.innings === 1 ? playOut(now, rng, tables) + 1 : p.target;
    const chase = p.innings === 1 ? { runs: 0, wickets: 0, balls: 0, order: orders[1], maxBalls, target } : now;
    const total = playOut(chase, chaseRng, tables);
    wins += total >= target ? 0 : total === target - 1 ? 0.5 : 1;
  }
  return wins / games;
}

/** Batting skills in batting order, for [first innings team, second innings team]. */
export function battingOrders(state) {
  const first = state.innings[0].battingTeam;
  return [first, 1 - first].map((t) => state.teams[t].players.map((p) => p.bat));
}

/** The scoreboard position after a stored ball. */
export function positionAfter(ball) {
  const s = ball.score;
  if (ball.inningsEnd && ball.innings === 1) return { innings: 2, runs: 0, wickets: 0, balls: 0, target: s.runs + 1 };
  return { innings: ball.innings, runs: s.runs, wickets: s.wickets, balls: s.legalBalls, target: s.target ?? null };
}

/** The position if the next ball were `outcome` ('0', '1', '4', '6', 'W'...). */
export function positionIf(position, outcome, maxBalls) {
  const p = { ...position, runs: position.runs + RUNS[outcome], wickets: position.wickets + (outcome === 'W' ? 1 : 0) };
  if (outcome !== 'wd' && outcome !== 'nb') p.balls += 1;
  const over = p.wickets >= 10 || p.balls >= maxBalls;
  return p.innings === 1 && over ? { innings: 2, runs: 0, wickets: 0, balls: 0, target: p.runs + 1 } : p;
}

/**
 * "What if the next ball is a six?" The batting side's chance now and after it.
 * "now" is the same estimate the worm shows for this ball.
 */
export function whatIf({ position, outcome, orders, maxBalls, seed, games = GAMES }) {
  const chance = (p) => winProbability({ position: p, orders, maxBalls, seed, games });
  const batting = (first) => (position.innings === 1 ? first : 1 - first);
  return { now: batting(chance(position)), then: batting(chance(positionIf(position, outcome, maxBalls))) };
}
