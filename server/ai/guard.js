// The grounding guard. An AI answer is thrown away (and the caller falls back to
// a rule-based answer, or refuses) if either check fails:
//   1. invented:      a number that is nowhere in the facts;
//   2. misattributed: a real number pinned on the wrong player. "Rao has 79 runs"
//      is still a lie when 79 is the team's total.
import { findPlayers, findTeams } from './entities.js';

const WORD_NUMBERS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100, century: 100,
};

const norm = (n) => String(Number(n));

/** Every number in a piece of text, digits and number words, normalised. */
export function numbersIn(text) {
  const found = [];
  for (const m of String(text).matchAll(/\d+(?:\.\d+)?/g)) found.push(norm(m[0]));
  for (const m of String(text).toLowerCase().matchAll(/\b[a-z]+\b/g)) {
    // "six" and "four" are also cricket shots ("hit a six"); only count them
    // when they are clearly used as a quantity ("six wickets", "four runs").
    const w = m[0];
    if (!(w in WORD_NUMBERS)) continue;
    // "a six over midwicket" is a shot, "six overs" is a quantity: plural units only.
    const quantity = /^\s*(runs|wickets|overs|balls|sixes|fours|boundaries|run|wicket|ball)\b/.test(String(text).slice(m.index + w.length).toLowerCase());
    if ((w === 'six' || w === 'four' || w === 'one') && !quantity) continue;
    found.push(norm(WORD_NUMBERS[w]));
  }
  return found;
}

/** All numbers present anywhere in a facts object. */
export function allowedNumbers(facts) {
  return new Set(numbersIn(JSON.stringify(facts)).filter((n) => n !== 'NaN'));
}

/** Numbers in `text` that are not backed by `facts`. Empty array = grounded. */
export function ungroundedNumbers(text, facts) {
  const allowed = facts instanceof Set ? facts : allowedNumbers(facts);
  return [...new Set(numbersIn(text))].filter((n) => !allowed.has(n));
}

/** Every number that belongs to one player: their batting and bowling rows, and overs they bowled. */
function numbersOf(name, facts, { dismissal }) {
  const own = [];
  for (const inn of facts.innings) {
    own.push(...inn.batting.filter((b) => b.name === name), ...inn.bowling.filter((b) => b.name === name));
    own.push(...inn.runsPerOver.filter((o) => o.bowler === name));
    // "24-1 (Rao, 3.2 ov)" holds the TEAM score, so it only counts when the text is about the dismissal.
    if (dismissal) own.push(...inn.fallOfWickets.filter((f) => f.includes(name)));
  }
  own.push(...(facts.lastBalls ?? []).filter((l) => l.includes(name)));
  return allowedNumbers(own);
}

const TEAM_WORDS = /\b(team|total|score|innings|target|chase|need|required|partnership|they|side)\b/i;

/** Numbers quoted about a player that are not that player's. Empty array = fine. */
export function misattributedNumbers(text, facts) {
  const bad = [];
  let subject = []; // carries over: "Rao leads the way, 79 runs so far"
  for (const clause of String(text).split(/[,;:()]|\.(?!\d)|\b(?:and|as|while|but|with the)\b/i)) {
    const players = findPlayers(clause, facts);
    if (players.length) subject = players;
    else if (findTeams(clause, facts).length || TEAM_WORDS.test(clause)) subject = [];
    if (!subject.length) continue;
    const dismissal = /\b(out|fell|dismissed|wicket|departed|gone)\b/i.test(clause);
    const pools = subject.map((name) => numbersOf(name, facts, { dismissal }));
    bad.push(...numbersIn(clause).filter((n) => !pools.some((pool) => pool.has(n))));
  }
  return [...new Set(bad)];
}
