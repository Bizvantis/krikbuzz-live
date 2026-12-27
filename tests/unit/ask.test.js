import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ruleAnswer, unknownPerson } from '../../server/ai/rules.js';
import { misattributedNumbers } from '../../server/ai/guard.js';
import { matchFacts } from '../../server/ai/facts.js';
import { applyBall, createGameState, currentInnings } from '../../shared/engine.js';
import { gameSetup } from '../../shared/teams.js';
import { seededRng } from '../../shared/ballModel.js';
import { bowlerForNextBall, decideOutcome } from '../../server/sim/outcomes.js';

// A real game, 85 deliveries in: innings 1 complete, chase under way.
const rng = seededRng(7);
const state = createGameState(gameSetup(3, 10));
for (let seq = 1; seq <= 85; seq++) {
  const inn = currentInnings(state);
  const bowler = bowlerForNextBall(state, rng);
  applyBall(state, { seq, game: 3, innings: inn.number, batter: inn.striker, nonStriker: inn.nonStriker, bowler, ...decideOutcome(state, bowler, rng) });
}
const facts = matchFacts(state);
const [inn1, inn2] = facts.innings;
const batter = [...inn1.batting].sort((a, b) => b.runs - a.runs)[0];
const other = inn1.batting.find((b) => b.runs !== inn1.runs && b.name !== batter.name);
const bowler = inn1.bowling[0];

describe('Ask: who is the question about?', () => {
  it('gives a player their own numbers, not the team total', () => {
    const a = ruleAnswer(`How many runs has ${batter.name} scored?`, facts);
    assert.match(a, new RegExp(`${batter.name} has ${batter.runs} runs? off ${batter.balls}`));
  });
  it('understands a surname, bowlers and economy', () => {
    assert.ok(ruleAnswer(`how many sixes did ${batter.name.split(' ')[1]} hit`, facts).includes(`${batter.sixes} six`));
    assert.ok(ruleAnswer(`How many wickets did ${bowler.name} take?`, facts).includes(`${bowler.wickets}/${bowler.runs}`));
    assert.ok(ruleAnswer(`what is the economy of ${bowler.name}`, facts).includes(String(bowler.economy)));
  });
  it('spots people who are not playing, in any case', () => {
    assert.equal(unknownPerson('How many runs did Virat Kohli score?', facts), 'Virat Kohli');
    assert.equal(unknownPerson('how many sixes has virat kohli hit', facts), 'virat kohli');
    assert.equal(unknownPerson('How many runs have they scored?', facts), null);
    assert.equal(unknownPerson(`How many runs did ${batter.name} score?`, facts), null);
    assert.equal(unknownPerson(`Is this at ${facts.venue}?`, facts), null);
  });
  it('answers about one team, one over, and what is left', () => {
    assert.ok(ruleAnswer(`what did ${inn1.battingTeam} score`, facts).includes(inn1.score));
    assert.ok(ruleAnswer('how many runs in the first over?', facts).includes(`${inn2.runsPerOver[0].runs} run`));
    assert.ok(ruleAnswer('how many balls are left', facts).includes(String(inn2.remaining.balls)));
    assert.equal(ruleAnswer('who scored the least runs', facts), null);
  });
});

describe('guard: is it the right person\'s number?', () => {
  const bad = (t) => assert.ok(misattributedNumbers(t, facts).length, `should reject: ${t}`);
  const ok = (t) => assert.deepEqual(misattributedNumbers(t, facts), [], `should accept: ${t}`);
  it('rejects a real number pinned on the wrong player', () => {
    bad(`${other.name} has scored ${inn1.runs} runs.`);
    bad(`${other.name} leads the way, ${inn1.runs} runs so far.`);
  });
  it('accepts correct sentences about players and teams', () => {
    ok(`${batter.name} has ${batter.runs} off ${batter.balls} balls.`);
    ok(`${batter.name} made ${batter.runs} as ${inn1.battingTeam} reached ${inn1.score}.`);
    ok(`${batter.name} hit ${batter.runs}, and ${bowler.name} took ${bowler.wickets}/${bowler.runs}.`);
    ok(`${inn1.battingTeam} finished on ${inn1.score} in ${inn1.overs} overs.`);
  });
});
