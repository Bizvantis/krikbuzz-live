import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBall,
  ballLabel,
  bucketForRuns,
  createGameState,
  currentInnings,
  formatOvers,
  predictionPoints,
  replayGame,
  runRate,
  scoreLine,
} from '../../shared/engine.js';
import { gameSetup } from '../../shared/teams.js';
import { bowlerForNextBall, decideOutcome, seededRng } from '../../server/sim/outcomes.js';

const setup = gameSetup(1, 2); // 2-over game keeps tests short
let seq = 0;
function ball(state, fields) {
  const inn = currentInnings(state);
  return {
    seq: ++seq,
    game: state.game,
    innings: inn.number,
    over: Math.floor(inn.legalBalls / 6),
    ball: (inn.legalBalls % 6) + 1,
    batter: inn.striker,
    nonStriker: inn.nonStriker,
    bowler: fields.bowler ?? 'B1',
    runs: 0,
    extra: null,
    wicket: null,
    ...fields,
  };
}
const play = (state, fields) => applyBall(state, ball(state, fields));

describe('buckets and points', () => {
  it('maps runs to buckets at the edges', () => {
    assert.equal(bucketForRuns(0), '0-5');
    assert.equal(bucketForRuns(5), '0-5');
    assert.equal(bucketForRuns(6), '6-10');
    assert.equal(bucketForRuns(10), '6-10');
    assert.equal(bucketForRuns(11), '11+');
    assert.equal(bucketForRuns(36), '11+');
  });

  it('scores 10 for exact, 3 for the adjacent bucket, 0 otherwise', () => {
    assert.equal(predictionPoints('6-10', 8), 10);
    assert.equal(predictionPoints('0-5', 8), 3);
    assert.equal(predictionPoints('11+', 8), 3);
    assert.equal(predictionPoints('11+', 2), 0);
    assert.equal(predictionPoints('0-5', 14), 0);
    assert.equal(predictionPoints('nonsense', 3), 0);
  });
});

describe('formatting', () => {
  it('formats overs from legal balls only', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(23), '3.5');
  });
  it('computes run rate per over to 2dp', () => {
    assert.equal(runRate(0, 0), 0);
    assert.equal(runRate(10, 6), 10);
    assert.equal(runRate(7, 4), 10.5);
    assert.equal(runRate(13, 9), 8.67);
  });
  it('labels balls', () => {
    assert.equal(ballLabel({ runs: 0 }), '•');
    assert.equal(ballLabel({ runs: 6 }), '6');
    assert.equal(ballLabel({ runs: 0, wicket: { kind: 'bowled' } }), 'W');
    assert.equal(ballLabel({ runs: 0, extra: { type: 'wd', runs: 1 } }), 'wd');
    assert.equal(ballLabel({ runs: 4, extra: { type: 'nb', runs: 1 } }), 'nb+4');
    assert.equal(ballLabel({ runs: 0, extra: { type: 'lb', runs: 2 } }), '2lb');
  });
});

describe('scoring engine', () => {
  it('counts only legal balls in overs, but all runs in the total', () => {
    const s = createGameState(setup);
    play(s, { runs: 4 });
    play(s, { extra: { type: 'wd', runs: 1 } });
    play(s, { runs: 1, extra: { type: 'nb', runs: 1 } });
    play(s, { extra: { type: 'lb', runs: 2 } });
    const inn = currentInnings(s);
    assert.equal(inn.runs, 4 + 1 + 2 + 2);
    assert.equal(inn.legalBalls, 2); // the four and the leg byes
    assert.equal(formatOvers(inn.legalBalls), '0.2');
    assert.deepEqual(inn.extras, { wd: 1, nb: 1, lb: 2, b: 0 });
    // Bowler is charged bat runs + wides + no-balls, not leg byes.
    assert.equal(inn.bowlers[0].runs, 4 + 1 + 1 + 1);
  });

  it('rotates strike on odd runs and at the end of an over', () => {
    const s = createGameState(setup);
    const [a, b] = [currentInnings(s).striker, currentInnings(s).nonStriker];
    play(s, { runs: 1 });
    assert.equal(currentInnings(s).striker, b);
    play(s, { runs: 2 });
    assert.equal(currentInnings(s).striker, b);
    for (let i = 0; i < 4; i++) play(s, { runs: 0 });
    // Over finished with b on strike, so a faces the next over.
    assert.equal(currentInnings(s).striker, a);
  });

  it('sets and clears the free hit', () => {
    const s = createGameState(setup);
    play(s, { extra: { type: 'nb', runs: 1 } });
    assert.equal(currentInnings(s).freeHit, true);
    play(s, { extra: { type: 'wd', runs: 1 } });
    assert.equal(currentInnings(s).freeHit, true, 'a wide keeps the free hit');
    play(s, { runs: 0 });
    assert.equal(currentInnings(s).freeHit, false);
  });

  it('handles wickets: next batter in, bowler credited except run outs, fall of wicket', () => {
    const s = createGameState(setup);
    const inn = currentInnings(s);
    const opener = inn.striker;
    play(s, { runs: 3 });
    play(s, { wicket: { kind: 'bowled', playerOut: inn.striker, fielder: null } });
    assert.equal(inn.wickets, 1);
    assert.equal(inn.batters.find((x) => x.name === inn.order[1]).out, true);
    assert.equal(inn.striker, inn.order[2]);
    assert.equal(inn.bowlers[0].wickets, 1);
    assert.equal(inn.fow[0].runs, 3);
    play(s, { wicket: { kind: 'run out', playerOut: opener, fielder: 'X' } });
    assert.equal(inn.wickets, 2);
    assert.equal(inn.bowlers[0].wickets, 1, 'run out is not credited to the bowler');
  });

  it('records maidens', () => {
    const s = createGameState(setup);
    for (let i = 0; i < 6; i++) play(s, { runs: 0, bowler: 'M' });
    assert.equal(currentInnings(s).bowlers[0].maidens, 1);
  });

  it('ends innings 1 after max overs, sets the target, and finishes a chase', () => {
    const s = createGameState(setup);
    let last;
    for (let i = 0; i < 12; i++) last = play(s, { runs: 1 });
    assert.equal(last.events.inningsComplete, 1);
    assert.equal(s.target, 13);
    assert.equal(s.innings.length, 2);
    play(s, { runs: 6 });
    const end = play(s, { runs: 6, bowler: 'B2' });
    play;
    assert.equal(end.events.gameComplete, false);
    const win = play(s, { runs: 1, bowler: 'B2' });
    assert.equal(win.events.gameComplete, true);
    assert.equal(s.status, 'complete');
    assert.match(s.result, /won by 10 wickets/);
  });

  it('declares a defended total and a tie', () => {
    const s = createGameState(setup);
    for (let i = 0; i < 12; i++) play(s, { runs: 1 });
    for (let i = 0; i < 12; i++) play(s, { runs: 0 });
    assert.match(s.result, /won by 12 runs/);

    const t = createGameState(setup);
    for (let i = 0; i < 12; i++) play(t, { runs: 1 });
    for (let i = 0; i < 12; i++) play(t, { runs: i === 0 ? 12 : 0 });
    assert.equal(t.result, 'Match tied');
  });

  it('ends an innings on 10 wickets', () => {
    const s = createGameState(gameSetup(1, 20));
    let r;
    for (let i = 0; i < 10; i++) r = play(s, { wicket: { kind: 'bowled', playerOut: currentInnings(s).striker, fielder: null } });
    assert.equal(r.events.inningsComplete, 1);
    assert.equal(s.innings[0].wickets, 10);
    assert.equal(s.target, 1);
  });

  it('rejects a ball for the wrong innings', () => {
    const s = createGameState(setup);
    assert.throws(() => applyBall(s, { ...ball(s, {}), innings: 2 }));
  });

  it('scoreLine shows chase maths in innings 2', () => {
    const s = createGameState(setup);
    for (let i = 0; i < 12; i++) play(s, { runs: 2 });
    play(s, { runs: 4 });
    const line = scoreLine(s, 2);
    assert.equal(line.target, 25);
    assert.equal(line.need, 21);
    assert.equal(line.ballsLeft, 11);
    assert.equal(line.requiredRate, 11.45);
  });
});

describe('simulator + engine together', () => {
  it('plays 30 full random games without breaking an invariant', () => {
    const rng = seededRng(42);
    for (let g = 1; g <= 30; g++) {
      const s = createGameState(gameSetup(g, 10));
      const log = [];
      let n = 0;
      while (s.status !== 'complete') {
        const inn = currentInnings(s);
        const bowler = bowlerForNextBall(s, rng);
        const o = decideOutcome(s, bowler, rng);
        const b = { seq: ++n, game: g, innings: inn.number, over: Math.floor(inn.legalBalls / 6), ball: 1, batter: inn.striker, nonStriker: inn.nonStriker, bowler, ...o };
        log.push(b);
        applyBall(s, b);
        assert.ok(inn.legalBalls <= 60);
        assert.ok(inn.wickets <= 10);
        assert.notEqual(inn.striker, inn.nonStriker);
      }
      // Replaying the log reproduces the exact same state (event sourcing).
      const replayed = replayGame(gameSetup(g, 10), log);
      assert.deepEqual(replayed.innings.map((i) => [i.runs, i.wickets, i.legalBalls]), s.innings.map((i) => [i.runs, i.wickets, i.legalBalls]));
      // Bowling quota respected and no bowler bowls consecutive overs.
      for (const inn of s.innings) {
        for (let i = 1; i < inn.overs.length; i++) assert.notEqual(inn.overs[i].bowler, inn.overs[i - 1].bowler);
        const counts = {};
        for (const o of inn.overs) counts[o.bowler] = (counts[o.bowler] ?? 0) + 1;
        assert.ok(Object.values(counts).every((c) => c <= 2));
        // Team runs = batters' runs + extras.
        const bat = inn.batters.reduce((t, x) => t + x.runs, 0);
        const ext = inn.extras.wd + inn.extras.nb + inn.extras.lb + inn.extras.b;
        assert.equal(inn.runs, bat + ext);
      }
    }
  });

  it('honours forced outcomes', () => {
    const s = createGameState(setup);
    const bowler = bowlerForNextBall(s, Math.random);
    assert.equal(decideOutcome(s, bowler, Math.random, '6').runs, 6);
    assert.ok(decideOutcome(s, bowler, Math.random, 'W').wicket);
    assert.equal(decideOutcome(s, bowler, Math.random, 'wd').extra.type, 'wd');
  });
});
