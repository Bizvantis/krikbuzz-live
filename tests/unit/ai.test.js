import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { numbersIn, ungroundedNumbers, allowedNumbers } from '../../server/ai/guard.js';
import { localCheck, normalise } from '../../server/ai/moderation.js';
import { askMatch } from '../../server/ai/ask.js';
import { ruleAnswer } from '../../server/ai/rules.js';
import { matchFacts } from '../../server/ai/facts.js';
import { validateLine, ballFacts } from '../../server/ai/commentary.js';
import { fallbackSummary, highlightCandidates } from '../../server/ai/summary.js';
import { applyBall, createGameState, currentInnings } from '../../shared/engine.js';
import { gameSetup } from '../../shared/teams.js';
import { templateCommentary } from '../../server/ai/templates.js';

function gameWithBalls() {
  const s = createGameState(gameSetup(1, 10));
  let seq = 0;
  const add = (f) => {
    const inn = currentInnings(s);
    applyBall(s, { seq: ++seq, game: 1, innings: inn.number, over: Math.floor(inn.legalBalls / 6), ball: 1, batter: inn.striker, nonStriker: inn.nonStriker, bowler: f.bowler ?? 'Rohan Thakur', runs: 0, extra: null, wicket: null, ...f });
  };
  add({ runs: 6 });
  add({ runs: 4 });
  add({ runs: 1 });
  add({ runs: 4 });
  add({ wicket: { kind: 'caught', playerOut: currentInnings(s).striker, fielder: 'Kabir Negi' } });
  add({ runs: 0 });
  return s;
}

describe('number guard', () => {
  it('finds digits, decimals and quantity words', () => {
    assert.deepEqual(numbersIn('scored 34 off 21 at 8.5'), ['34', '21', '8.5']);
    assert.deepEqual(numbersIn('took two wickets'), ['2']);
    assert.deepEqual(numbersIn('hit a six over the rope'), []);
    assert.deepEqual(numbersIn('six sixes'), ['6']);
    assert.deepEqual(numbersIn('four runs'), ['4']);
  });

  it('accepts numbers present in facts and flags invented ones', () => {
    const facts = { runs: 34, balls: 21, overs: '4.3' };
    assert.deepEqual(ungroundedNumbers('34 off 21 balls after 4.3 overs', facts), []);
    assert.deepEqual(ungroundedNumbers('34 off 21, a strike rate of 161.9', facts), ['161.9']);
    assert.deepEqual(ungroundedNumbers('he has scored three centuries', allowedNumbers(facts)), ['3']);
    assert.deepEqual(ungroundedNumbers('he scored fifty runs', facts), ['50']);
  });
});

describe('moderation filter', () => {
  const blocked = (t) => assert.ok(localCheck(t), `should block: ${t}`);
  const allowed = (t) => assert.equal(localCheck(t), null, `should allow: ${t}`);

  it('blocks profanity, including disguised spellings', () => {
    blocked('you are a fucking idiot');
    blocked('f*ck this bowler');
    blocked('f**king useless');
    blocked('sh1t batting');
    blocked('F U C K');
    blocked('fuuuuuck');
    blocked('chutiya hai yeh');
    blocked('bhenchod kya kar raha');
    blocked('b@stard');
  });

  it('blocks threats, hate and spam', () => {
    blocked('I will kill you after the match');
    blocked('go back to pakistan');
    blocked('cheap tickets at http://scam.example');
    blocked('join 1xbet for sure wins');
  });

  it('allows normal banter and cricket words', () => {
    allowed('What a shot! Six over long on');
    allowed('this hit was massive, scunthorpe fans rejoice');
    allowed('Bowler is leaking runs, terrible over');
    allowed('Kya shot hai bhai!!!');
    allowed('Assam and Dickson are batting well');
  });

  it('normalises leetspeak and repeated letters', () => {
    assert.equal(normalise('Sh1iiiit'), 'shiit');
  });
});

describe('ask the match: rules', () => {
  const facts = matchFacts(gameWithBalls());

  it('names the top scorer from the data', () => {
    const a = ruleAnswer('who is the top scorer?', facts);
    const top = facts.innings[0].batting.reduce((m, b) => (b.runs > m.runs ? b : m));
    assert.ok(a.includes(top.name), a);
    assert.ok(a.includes(String(top.runs)));
    assert.deepEqual(ungroundedNumbers(a, facts), []);
  });

  it('names the best bowler', () => {
    const a = ruleAnswer('best bowler so far?', facts);
    assert.match(a, /Rohan Thakur with 1\/15/);
  });

  it('every rule answer is grounded', () => {
    const qs = ['score?', 'run rate', 'how many sixes', 'fours', 'who is batting', 'extras', 'last wicket', 'toss', 'venue', 'partnership', 'who is bowling'];
    for (const q of qs) {
      const a = ruleAnswer(q, facts);
      assert.ok(a, `no answer for ${q}`);
      assert.deepEqual(ungroundedNumbers(a, facts), [], `${q} -> ${a}`);
    }
  });

  it('refuses future and out-of-data questions without calling the LLM', async () => {
    for (const q of ['Who will win?', "What is Arjun Rao's career average?", 'predict the next over', 'Weather in Bengaluru?']) {
      const r = await askMatch(q, facts, `t-${q}`);
      assert.equal(r.source, 'refusal', q);
    }
  });

  it('falls back to rules when no LLM is configured', async () => {
    const r = await askMatch('Who is the top scorer?', facts, 'k1');
    assert.equal(r.source, 'rules');
    assert.ok(r.grounded);
  });

  it('refuses unknown questions instead of guessing', async () => {
    const r = await askMatch('What did the captain eat for breakfast?', facts, 'k2');
    assert.equal(r.source, 'refusal');
  });
});

describe('commentary', () => {
  const b = {
    seq: 7, over: 3, ball: 2, bowler: 'Rohan Thakur', batter: 'Arjun Rao', runs: 6, extra: null, wicket: null, freeHit: false,
    score: { runs: 41, wickets: 1, overs: '3.2' },
  };

  it('template lines exist for every outcome', () => {
    assert.match(templateCommentary(b), /SIX/);
    assert.match(templateCommentary({ ...b, runs: 0, wicket: { kind: 'bowled', playerOut: 'Arjun Rao' } }), /OUT/);
    assert.match(templateCommentary({ ...b, runs: 0, extra: { type: 'wd', runs: 1 } }), /Wide/);
  });

  it('rejects AI lines with invented numbers or junk', () => {
    const f = ballFacts(b);
    assert.ok(validateLine('SIX! Rao sends Thakur into the stands, 41/1 now!', f));
    assert.equal(validateLine('SIX! That went 102 metres!', f), null);
    assert.equal(validateLine('', f), null);
  });
});

describe('innings summary fallback', () => {
  it('produces 3 grounded highlights', () => {
    const s = gameWithBalls();
    const facts = matchFacts(s).innings[0];
    const sum = fallbackSummary(facts, false);
    assert.equal(sum.highlights.length, 3);
    for (const h of [sum.summary, ...highlightCandidates(facts)]) {
      // highlight numbers come from facts (summary adds runs+1 target, a rule-computed number)
      if (h === sum.summary) continue;
      assert.deepEqual(ungroundedNumbers(h, facts), [], h);
    }
  });
});
