// Decides what happens on the next delivery. Pure apart from the injected rng,
// so it is easy to unit test with a seeded generator.
import { currentInnings } from '../../shared/engine.js';

// Base weights per 1000 deliveries, loosely based on T20 averages.
const BASE = { 0: 330, 1: 340, 2: 75, 3: 8, 4: 110, 6: 50, W: 45, wd: 32, nb: 7, lb: 15, b: 4 };

const DISMISSALS = [
  ['caught', 55],
  ['bowled', 20],
  ['lbw', 13],
  ['run out', 7],
  ['stumped', 5],
];

export const FORCEABLE = ['0', '1', '2', '3', '4', '6', 'W', 'wd', 'nb', 'lb', 'b'];

function pick(entries, rng) {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [key, w] of entries) {
    r -= w;
    if (r < 0) return key;
  }
  return entries[entries.length - 1][0];
}

/** Mulberry32: small seeded PRNG for deterministic tests. */
export function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weightsFor(state, inn, batter) {
  const w = { ...BASE };
  const progress = inn.legalBalls / (state.maxOvers * 6);
  if (progress < 0.3) {
    w[4] *= 1.3; // powerplay: field is up
  } else if (progress > 0.75) {
    w[6] *= 1.8; // death overs: swing hard
    w[4] *= 1.3;
    w.W *= 1.4;
    w[0] *= 0.85;
  }
  // Skill: weaker batters get out more and clear the rope less.
  const skill = batter?.bat ?? 0.5;
  w.W *= 1.6 - skill;
  w[6] *= 0.5 + skill;
  w[4] *= 0.6 + skill * 0.6;
  // Chasing a steep target raises aggression.
  if (inn.number === 2 && state.target) {
    const ballsLeft = state.maxOvers * 6 - inn.legalBalls;
    const rrr = ballsLeft > 0 ? ((state.target - inn.runs) * 6) / ballsLeft : 0;
    if (rrr > 10) {
      w[6] *= 1.5;
      w[4] *= 1.2;
      w.W *= 1.3;
    }
  }
  return w;
}

function fielderFrom(team, exclude, rng) {
  const options = team.players.filter((p) => p.name !== exclude);
  return options[Math.floor(rng() * options.length)].name;
}

/**
 * Returns { runs, extra, wicket } for the next delivery.
 * `forced` (admin control) pins the outcome key, e.g. "W" or "6".
 */
export function decideOutcome(state, bowlerName, rng = Math.random, forced = null) {
  const inn = currentInnings(state);
  const battingTeam = state.teams[inn.battingTeam];
  const bowlingTeam = state.teams[inn.bowlingTeam];
  const striker = battingTeam.players.find((p) => p.name === inn.striker);
  const bowler = bowlingTeam.players.find((p) => p.name === bowlerName);

  let key = forced && FORCEABLE.includes(forced) ? forced : pick(Object.entries(weightsFor(state, inn, striker)), rng);

  // A free hit can only end in a run out.
  if (key === 'W' && inn.freeHit && !forced) key = '1';

  switch (key) {
    case 'wd':
      return { runs: 0, extra: { type: 'wd', runs: rng() < 0.04 ? 5 : 1 }, wicket: null };
    case 'nb': {
      const bat = pick([['0', 40], ['1', 30], ['4', 20], ['6', 10]], rng);
      return { runs: Number(bat), extra: { type: 'nb', runs: 1 }, wicket: null };
    }
    case 'lb':
    case 'b':
      return { runs: 0, extra: { type: key, runs: rng() < 0.8 ? 1 : 4 }, wicket: null };
    case 'W': {
      let kind = inn.freeHit ? 'run out' : pick(DISMISSALS, rng);
      if (kind === 'stumped' && bowler?.bowl !== 'spin') kind = 'caught';
      if (kind === 'run out') {
        const playerOut = rng() < 0.6 ? inn.striker : inn.nonStriker;
        return { runs: 0, extra: null, wicket: { kind, playerOut, fielder: fielderFrom(bowlingTeam, null, rng) } };
      }
      let fielder = null;
      if (kind === 'caught') fielder = rng() < 0.08 ? bowlerName : fielderFrom(bowlingTeam, bowlerName, rng);
      if (kind === 'stumped') fielder = bowlingTeam.players.find((p) => p.wk)?.name ?? fielderFrom(bowlingTeam, bowlerName, rng);
      return { runs: 0, extra: null, wicket: { kind, playerOut: inn.striker, fielder } };
    }
    default:
      return { runs: Number(key), extra: null, wicket: null };
  }
}

/**
 * Pick the bowler for the over that is about to start: never the bowler of the
 * previous over, and nobody beyond the per-bowler quota (maxOvers / 5).
 */
export function chooseBowler(state, rng = Math.random) {
  const inn = currentInnings(state);
  const team = state.teams[inn.bowlingTeam];
  const quota = Math.ceil(state.maxOvers / 5);
  const previous = inn.overs[inn.overs.length - 1]?.bowler ?? null;
  const oversBy = (name) => inn.overs.filter((o) => o.bowler === name).length;
  const bowlers = team.players.filter((p) => p.bowl);
  let options = bowlers.filter((p) => p.name !== previous && oversBy(p.name) < quota);
  if (!options.length) options = team.players.filter((p) => p.name !== previous);
  // Prefer the bowlers who have bowled least so the attack rotates.
  const least = Math.min(...options.map((p) => oversBy(p.name)));
  const fresh = options.filter((p) => oversBy(p.name) === least);
  return fresh[Math.floor(rng() * fresh.length)].name;
}

/** Bowler for the next delivery: the current over's bowler, or a new one. */
export function bowlerForNextBall(state, rng = Math.random) {
  const inn = currentInnings(state);
  const overIndex = Math.floor(inn.legalBalls / 6);
  const last = inn.overs[inn.overs.length - 1];
  if (last && last.over === overIndex && !last.complete) return last.bowler;
  return chooseBowler(state, rng);
}
