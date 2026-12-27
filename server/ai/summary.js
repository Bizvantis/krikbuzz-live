// G2: innings summary with 3 highlights, generated when an innings ends.
// Highlight candidates are computed by code; the model only chooses and
// phrases them. Output passes the same number guard as everything else, and a
// fully deterministic summary is used if the model fails or invents a number.
import { config } from '../config.js';
import { completeWhenFree, parseJson } from './llm.js';
import { allowedNumbers, misattributedNumbers, ungroundedNumbers } from './guard.js';

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function highlightCandidates(f) {
  const out = [];
  const bat = [...f.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  if (bat[0]?.runs > 0) out.push(`${bat[0].name} top-scored with ${bat[0].runs} off ${bat[0].balls} balls (${count(bat[0].fours, 'four')}, ${count(bat[0].sixes, 'six', 'sixes')})`);
  const bowl = [...f.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
  if (bowl[0]?.wickets > 0) out.push(`${bowl[0].name} took ${bowl[0].wickets}/${bowl[0].runs} in ${bowl[0].overs} overs`);
  const bigOver = [...f.runsPerOver].sort((a, b) => b.runs - a.runs)[0];
  if (bigOver) out.push(`The biggest over was over ${bigOver.over}, bowled by ${bigOver.bowler}, which went for ${bigOver.runs}`);
  const econ = f.bowling.filter((b) => b.overs !== '0.0').sort((a, b) => a.economy - b.economy)[0];
  if (econ) out.push(`${econ.name} was the most economical at ${econ.economy} an over`);
  if (f.totalSixes > 0) out.push(`${f.battingTeam} hit ${count(f.totalSixes, 'six', 'sixes')} and ${count(f.totalFours, 'four')}`);
  if (f.extras.total > 0) out.push(`${f.bowlingTeam} gave away ${count(f.extras.total, 'extra')}`);
  return out;
}

export function fallbackSummary(f, chase) {
  const summary = `${f.battingTeam} finished on ${f.score} in ${f.overs} overs at ${f.runRate} an over.${
    chase ? '' : ` ${f.bowlingTeam} need ${f.runs + 1} to win.`
  }`;
  return { summary, highlights: highlightCandidates(f).slice(0, 3), source: 'rules' };
}

const SYSTEM = `You write a short end-of-innings summary for a cricket app.
Use ONLY the INNINGS facts and the HIGHLIGHT CANDIDATES. Every number must appear in them exactly. No new numbers.
Reply with JSON only: {"summary": "2 sentences", "highlights": ["exactly 3 short highlights chosen from the candidates"]}`;

export async function summariseInnings(facts, { result = null, squads = {} } = {}) {
  const candidates = highlightCandidates(facts);
  const context = { innings: facts, highlightCandidates: candidates, ...(result ? { result } : {}) };
  const text = await completeWhenFree({
    purpose: 'summary',
    model: config.llm.smartModel,
    system: SYSTEM,
    user: JSON.stringify(context),
    maxTokens: 300,
    json: true,
    timeoutMs: 15_000,
  });
  const parsed = parseJson(text);
  const allowed = allowedNumbers(context);
  const scope = { squads, innings: [facts] };
  if (
    parsed &&
    typeof parsed.summary === 'string' &&
    Array.isArray(parsed.highlights) &&
    parsed.highlights.length >= 3 &&
    [parsed.summary, ...parsed.highlights].every((t) => typeof t === 'string' && !ungroundedNumbers(t, allowed).length && !misattributedNumbers(t, scope).length)
  ) {
    return { summary: parsed.summary.trim(), highlights: parsed.highlights.slice(0, 3).map((h) => h.trim()), source: 'ai' };
  }
  const fb = fallbackSummary(facts, facts.innings === 2);
  if (result) fb.summary += ` ${result}.`;
  return fb;
}
