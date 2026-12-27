// Deterministic answers for "Ask the match": plain code over the fact sheet, no
// LLM. First work out who the question is about (a player, a team, or the game),
// then which stat. Returns null when nothing matches, and the caller refuses.
import { findPlayers, findTeams } from './entities.js';

const listJoin = (arr) => (arr.length <= 1 ? arr.join('') : `${arr.slice(0, -1).join(', ')} and ${arr[arr.length - 1]}`);
const n = (count, unit, plural = `${unit}s`) => `${count} ${count === 1 ? unit : plural}`;
const current = (facts) => facts.innings.find((i) => i.status === 'in progress') ?? facts.innings[facts.innings.length - 1];

/** Rows sharing the best value of `key`, keeping ties. */
function best(rows, key, pick = Math.max) {
  if (!rows.length) return [];
  const top = pick(...rows.map((r) => r[key]));
  return rows.filter((r) => r[key] === top);
}

const NOT_A_NAME = new Set(
  `they we he she it them you i both all each any the this that these those a an so far has have had been did does do is are was were many much most total far in now
   team teams side sides batting bowling batsman batsmen batter batters bowler bowlers opener openers striker everyone anyone somebody someone nobody player players
   india fans who what how`.split(/\s+/),
);

/**
 * A person the question names who isn't playing ("Virat Kohli"), or null.
 * Looks at the subject of "how many runs did ___ score", and at capitalised names.
 */
export function unknownPerson(question, facts) {
  if (findPlayers(question, facts).length || findTeams(question, facts).length) return null;
  const q = question.replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim();
  const subject = q.match(/\b(?:did|has|have|does|is|was)\s+((?:[a-z'’]+\s+){1,3}?)(?:scored?|taken?|took|hit|made|make|bowled?|conceded?|out|dismissed|batting|bowling|doing|got|get)\b/i)?.[1]?.trim();
  if (subject && !subject.toLowerCase().split(' ').some((w) => NOT_A_NAME.has(w))) return subject;
  const known = new Set(`${facts.venue} ${facts.toss} ${facts.match}`.toLowerCase().match(/[a-z]+/g));
  const name = q.match(/(?<=\S\s)[A-Z][a-z]+(?: [A-Z][a-z]+)+/)?.[0];
  return name && !name.toLowerCase().split(' ').some((w) => known.has(w)) ? name : null;
}

function playerAnswer(q, name, facts) {
  const team = Object.keys(facts.squads).find((t) => facts.squads[t].includes(name));
  const bat = facts.innings.flatMap((i) => i.batting).find((b) => b.name === name);
  const bowl = facts.innings.flatMap((i) => i.bowling).find((b) => b.name === name);
  const notBatted = `${name} (${team}) hasn't batted in this game.`;
  const notBowled = `${name} (${team}) hasn't bowled in this game.`;
  const batLine = bat && `${name} has ${n(bat.runs, 'run')} off ${n(bat.balls, 'ball')} (${n(bat.fours, 'four')}, ${n(bat.sixes, 'six', 'sixes')})`;
  const bowlLine = bowl && `${name} has ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs`;

  if (/wickets?|bowl|econom|overs|figures|conced|maiden|dot/.test(q)) {
    if (!bowl) return notBowled;
    if (/econom/.test(q)) return `${name}'s economy is ${bowl.economy}: ${bowl.runs} runs in ${bowl.overs} overs.`;
    if (/dot/.test(q)) return `${name} has bowled ${n(bowl.dotBalls, 'dot ball')}.`;
    if (/maiden/.test(q)) return `${name} has bowled ${n(bowl.maidens, 'maiden')}.`;
    return `${bowlLine}.`;
  }
  if (/strike rate|\bsr\b/.test(q)) return bat ? `${name}'s strike rate is ${bat.strikeRate}: ${bat.runs} off ${n(bat.balls, 'ball')}.` : notBatted;
  if (/dismiss|\bout\b|get out|wicket/.test(q)) {
    if (!bat) return notBatted;
    return /^(batting|not out)/.test(bat.status) ? `${name} is not out, on ${bat.runs} off ${n(bat.balls, 'ball')}.` : `${name}: ${bat.status}, for ${bat.runs} off ${n(bat.balls, 'ball')}.`;
  }
  if (/\bsix(es)?\b/.test(q)) return bat ? `${name} has hit ${n(bat.sixes, 'six', 'sixes')}.` : notBatted;
  if (/\bfours?\b|boundar/.test(q)) return bat ? `${name} has hit ${n(bat.fours, 'four')} and ${n(bat.sixes, 'six', 'sixes')}.` : notBatted;
  if (/runs?|scor|\bbat|made/.test(q)) return bat ? `${batLine}.` : notBatted;
  if (bat || bowl) return `${[batLine, bowlLine].filter(Boolean).join('. ')}.`;
  return `${name} is in the ${team} squad but hasn't batted or bowled yet.`;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

function overAnswer(q, inn) {
  const done = inn.runsPerOver;
  const say = (o) => `Over ${o.over} (${inn.battingTeam} batting, ${o.bowler} bowling): ${n(o.runs, 'run')}, ${n(o.wickets, 'wicket')}.`;
  if (/(expensive|biggest|costliest|most productive|best) over|over.*(most (runs|expensive)|biggest|costliest)/.test(q)) {
    const top = best(done, 'runs');
    return top.length ? `Biggest over for ${inn.battingTeam}: ${listJoin(top.map((o) => `over ${o.over} by ${o.bowler}`))}, ${n(top[0].runs, 'run')}.` : null;
  }
  if (/\b(last|previous) over\b/.test(q)) return done.length ? say(done[done.length - (inn.currentBowler && done.length > 1 ? 2 : 1)]) : null;
  if (/\bthis over\b|\bcurrent over\b/.test(q)) return done.length ? say(done[done.length - 1]) : null;
  const word = ORDINALS.findIndex((o) => new RegExp(`\\b${o} over\\b`).test(q));
  const number = word >= 0 ? word + 1 : Number(q.match(/\bover (?:number )?(\d+)\b/)?.[1] ?? q.match(/\b(\d+)(?:st|nd|rd|th) over\b/)?.[1]);
  if (!number) return null;
  const over = done.find((o) => o.over === number);
  return over ? say(over) : `Over ${number} of the ${inn.battingTeam} innings hasn't been bowled.`;
}

/** @returns {string|null} */
export function ruleAnswer(question, facts) {
  const q = question.toLowerCase();
  const players = findPlayers(question, facts);
  if (players.length) return players.slice(0, 2).map((p) => playerAnswer(q, p, facts)).join(' ');

  const all = facts.innings;
  const team = findTeams(question, facts)[0];
  const inn = (team && all.find((i) => i.battingTeam === team)) || current(facts);
  const scope = team ? [inn] : all;
  const tag = (i) => (all.length > 1 ? ` for ${i.battingTeam}` : '');
  const batting = scope.flatMap((i) => i.batting.map((b) => ({ ...b, i })));
  const bowling = (team ? all.filter((i) => i.bowlingTeam === team) : all).flatMap((i) => i.bowling.map((b) => ({ ...b, i })));
  if (team && !all.some((i) => i.battingTeam === team) && !/wicket|bowl|econom|extras/.test(q)) return `${team} haven't batted yet in this game.`;

  // --- leaders ---
  if (/top[- ]?scor|highest (individual )?scor|most runs|scored (the )?most|leading run|best bat/.test(q)) {
    const top = best(batting, 'runs');
    if (!top[0]?.runs) return 'Nobody has scored yet in this game.';
    return `Top scorer so far: ${listJoin(top.map((r) => `${r.name} with ${r.runs} off ${n(r.balls, 'ball')}${tag(r.i)}`))}.`;
  }
  if (/best bowl|most wickets|best (bowling )?figures|wicket[- ]taker|bowled best/.test(q)) {
    const top = best(best(bowling, 'wickets'), 'runs', Math.min);
    if (!top[0]?.wickets) return 'No bowler has taken a wicket yet in this game.';
    return `Best bowling so far: ${listJoin(top.map((r) => `${r.name} with ${r.wickets}/${r.runs} in ${r.overs} overs`))}.`;
  }
  if (/econom/.test(q)) {
    const top = best(bowling.filter((b) => b.overs !== '0.0'), 'economy', Math.min);
    return top.length ? `Most economical: ${listJoin(top.map((r) => `${r.name} at ${r.economy} an over (${r.overs} overs)`))}.` : null;
  }
  const boundary = /\bmost (sixes|fours)\b|\bhit the most\b/.test(q) && (/\bfours?\b/.test(q) ? 'fours' : 'sixes');
  if (boundary) {
    const top = best(batting, boundary);
    return top[0]?.[boundary] ? `Most ${boundary}: ${listJoin(top.map((r) => r.name))} with ${top[0][boundary]}.` : `Nobody has hit a ${boundary === 'fours' ? 'four' : 'six'} yet.`;
  }

  // --- overs and recent balls ---
  if (/\b(last|recent|previous) (\w+ )?(balls?|deliver(y|ies))\b/.test(q) && facts.lastBalls?.length) return `Last balls: ${facts.lastBalls.join('; ')}.`;
  if (/overs? (are )?(left|remaining)|balls? (are )?(left|remaining)/.test(q)) {
    return inn.remaining ? `${inn.battingTeam} have ${inn.remaining.overs} overs (${n(inn.remaining.balls, 'ball')}) left.` : `The ${inn.battingTeam} innings is complete.`;
  }
  const over = overAnswer(q, inn);
  if (over) return over;

  // --- innings totals ---
  if (/\bsix(es)?\b/.test(q)) return `${scope.map((i) => `${i.battingTeam} have hit ${n(i.totalSixes, 'six', 'sixes')}`).join('; ')}.`;
  if (/\bfours?\b|boundar/.test(q)) return `${scope.map((i) => `${i.battingTeam}: ${n(i.totalFours, 'four')} and ${n(i.totalSixes, 'six', 'sixes')}`).join('; ')}.`;
  if (/dot balls?|\bdots\b/.test(q)) {
    return `${scope.map((i) => `${i.battingTeam} have faced ${n(i.bowling.reduce((s, b) => s + b.dotBalls, 0), 'dot ball')}`).join('; ')}.`;
  }
  if (/required|\bneed|\btarget|\bchas|\brrr\b|asking rate|win(ning)? the (match|game)|who('s| is) (winning|ahead)/.test(q) && !/who won/.test(q)) {
    const chasing = all.find((i) => i.chase);
    if (!chasing) return `There is no target yet: ${current(facts).battingTeam} are batting first, ${current(facts).score} after ${current(facts).overs} overs.`;
    const { target, runsNeeded, ballsLeft, requiredRunRate } = chasing.chase;
    if (facts.status.startsWith('complete')) return `This game is ${facts.status}.`;
    return `${chasing.battingTeam} need ${n(runsNeeded, 'run')} from ${n(ballsLeft, 'ball')} to reach ${target}. Required rate: ${requiredRunRate}.`;
  }
  if (/run ?rate|\bcrr\b|scoring rate/.test(q)) return `${inn.battingTeam}: ${inn.runRate} runs per over (${inn.score} in ${inn.overs} overs).`;

  // --- who is out there ---
  if (/partnership/.test(q) && inn.atTheCrease) return `The current partnership is ${inn.atTheCrease.partnership}.`;
  if (/who.*(batting|crease|strike)|batsmen|batters? (in|at)/.test(q) && inn.atTheCrease) {
    const { striker: s, nonStriker: o } = inn.atTheCrease;
    return `${s.name} (${s.runs} off ${s.balls}) is on strike, with ${o.name} (${o.runs} off ${o.balls}) at the other end.`;
  }
  if (/who.*bowling|current bowler|bowling now/.test(q)) {
    const b = inn.bowling.find((x) => x.name === inn.currentBowler);
    return b ? `${b.name} is bowling: ${b.wickets}/${b.runs} in ${b.overs} overs.` : 'An over has just finished; the next bowler has not started yet.';
  }

  // --- wickets, extras ---
  if (/extras|wides?\b|no[- ]?balls?|byes/.test(q)) {
    const e = inn.extras;
    return `${inn.bowlingTeam} have conceded ${n(e.total, 'extra')}: ${n(e.wides, 'wide')}, ${n(e.noBalls, 'no-ball')}, ${n(e.legByes, 'leg bye')} and ${n(e.byes, 'bye')}.`;
  }
  if (/wickets? (in hand|left|remaining)/.test(q) && inn.remaining) return `${inn.battingTeam} have ${n(inn.remaining.wicketsInHand, 'wicket')} in hand.`;
  if (/wickets?|\bfow\b|who (got |is |was )?out/.test(q)) {
    if (!inn.fallOfWickets.length) return `${inn.battingTeam} haven't lost a wicket yet.`;
    if (/last wicket|who (got |is |was )?out/.test(q)) return `Last wicket: ${inn.fallOfWickets[inn.fallOfWickets.length - 1]}.`;
    return `${inn.battingTeam} have lost ${n(inn.wickets, 'wicket')}: ${inn.fallOfWickets.join(', ')}.`;
  }

  // --- the game itself ---
  if (/toss/.test(q)) return `${facts.toss}.`;
  if (/venue|stadium|which ground|where\b.*(played|playing|match|game)/.test(q)) return `This game is at ${facts.venue}.`;
  if (/previous (game|match)|last (game|match)|who won/.test(q)) {
    if (facts.status.startsWith('complete')) return `This game is ${facts.status}.`;
    return facts.previousGame ? `Previous game: ${facts.previousGame}.` : 'This is the first game on record.';
  }
  if (/(who|which teams?).*playing/.test(q)) return `${facts.match}, ${facts.format}, at ${facts.venue}.`;
  if (/\bscore\b|\btotal\b|how many runs|what.?s happening|\bstatus\b|\bupdate\b/.test(q)) {
    const lines = scope.map((i) => `${i.battingTeam} ${i.score} (${i.overs} ov)`);
    return `${lines.join(', ')}.${facts.status.startsWith('complete') ? ` ${facts.status}.` : ''}`;
  }
  return null;
}
