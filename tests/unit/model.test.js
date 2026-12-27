import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyBall, createGameState, currentInnings, scoreLine } from '../../shared/engine.js';
import { gameSetup } from '../../shared/teams.js';
import { seededRng } from '../../shared/ballModel.js';
import { battingOrders, positionAfter, positionIf, whatIf, winProbability } from '../../shared/winprob.js';
import { auditGame } from '../../shared/audit.js';
import { bowlerForNextBall, decideOutcome } from '../../server/sim/outcomes.js';

/** Play a full game with the real engine; returns the final state and every ball. */
function playGame(game) {
  const rng = seededRng(game * 31);
  const state = createGameState(gameSetup(game, 10));
  const balls = [];
  while (state.status !== 'complete') {
    const inn = currentInnings(state);
    const bowler = bowlerForNextBall(state, rng);
    const ball = {
      seq: balls.length + 1, game, innings: inn.number, over: Math.floor(inn.legalBalls / 6), ball: (inn.legalBalls % 6) + 1,
      batter: inn.striker, nonStriker: inn.nonStriker, bowler, ...decideOutcome(state, bowler, rng),
    };
    const { events } = applyBall(state, ball);
    balls.push({ ...ball, score: scoreLine(state, ball.innings), inningsEnd: !!events.inningsComplete });
  }
  return { state, balls };
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const games = Array.from({ length: 300 }, (_, i) => playGame(i + 1));

describe('ball model realism (300 simulated T10 games)', () => {
  const first = games.map((g) => g.state.innings[0]);
  it('first innings average 85 to 110 runs', () => {
    const avg = mean(first.map((i) => i.runs));
    assert.ok(avg > 85 && avg < 110, `avg ${avg.toFixed(1)}`);
  });
  it('about 3.5 to 6 wickets fall, and all out is rare', () => {
    const avg = mean(first.map((i) => i.wickets));
    assert.ok(avg > 3.5 && avg < 6, `avg ${avg.toFixed(2)}`);
    assert.ok(first.filter((i) => i.wickets === 10).length < 15);
  });
  it('neither batting first nor chasing dominates, and every bucket is worth picking', () => {
    const chased = games.filter((g) => /wicket/.test(g.state.result)).length / games.length;
    assert.ok(chased > 0.38 && chased < 0.62, `chase win rate ${chased.toFixed(2)}`);
    const overs = games.flatMap((g) => g.state.innings.flatMap((i) => i.overs.filter((o) => o.balls.length >= 6).map((o) => o.runs)));
    const share = [overs.filter((r) => r <= 5), overs.filter((r) => r > 5 && r <= 10), overs.filter((r) => r > 10)].map((x) => x.length / overs.length);
    assert.ok(share.every((s) => s > 0.18), `buckets ${share.map((s) => s.toFixed(2))}`);
  });
});

describe('win probability', () => {
  const at = (g, ball, sims = 400) => winProbability({ position: positionAfter(ball), orders: battingOrders(g.state), maxBalls: 60, seed: ball.seq, games: sims });

  it('is identical for every fan at the same ball', () => {
    assert.equal(at(games[0], games[0].balls[30]), at(games[0], games[0].balls[30]));
  });
  it('is 0 or 1 once the game is decided', () => {
    for (const g of games.slice(0, 40)) {
      const p = at(g, g.balls[g.balls.length - 1], 20);
      const expected = /wicket/.test(g.state.result) ? 0 : /tied/.test(g.state.result) ? 0.5 : 1;
      assert.equal(p, expected, g.state.result);
    }
  });
  it('is calibrated: when it says X%, that side wins about X% of the time', () => {
    const buckets = [[], [], [], []];
    for (const g of games) {
      const won = /wicket/.test(g.state.result) ? 0 : /tied/.test(g.state.result) ? 0.5 : 1;
      for (const share of [0.25, 0.5, 0.75]) {
        const p = at(g, g.balls[Math.floor(g.balls.length * share)], 120);
        buckets[Math.min(3, Math.floor(p * 4))].push([p, won]);
      }
    }
    for (const b of buckets) {
      const said = mean(b.map((x) => x[0]));
      const happened = mean(b.map((x) => x[1]));
      assert.ok(Math.abs(said - happened) < 0.12, `said ${said.toFixed(2)}, happened ${happened.toFixed(2)} (n=${b.length})`);
    }
  });
});

describe('what if the next ball is...', () => {
  const swing = (g, ball, outcome) => whatIf({ position: positionAfter(ball), outcome, orders: battingOrders(g.state), maxBalls: 60, seed: ball.seq });

  it('a six always helps the batting side more than a dot, and a wicket hurts', () => {
    for (const g of games.slice(0, 12)) {
      for (const ball of [g.balls[20], g.balls[45]]) {
        const six = swing(g, ball, '6');
        assert.ok(six.then > six.now, `six: ${six.now} -> ${six.then}`);
        assert.ok(six.then > swing(g, ball, '0').then);
        assert.ok(swing(g, ball, 'W').then < six.now + 0.02);
      }
    }
  });
  it('the last ball of the first innings starts the chase', () => {
    const last = { innings: 1, runs: 90, wickets: 4, balls: 59, target: null };
    assert.deepEqual(positionIf(last, '4', 60), { innings: 2, runs: 0, wickets: 0, balls: 0, target: 95 });
    assert.equal(positionIf(last, 'wd', 60).innings, 1);
  });
  it('hitting the winning runs makes it certain', () => {
    const g = games[0];
    const r = whatIf({ position: { innings: 2, runs: 90, wickets: 3, balls: 50, target: 94 }, outcome: '4', orders: battingOrders(g.state), maxBalls: 60, seed: 1, games: 50 });
    assert.equal(r.then, 1);
  });
});

describe('verify every ball', () => {
  const copy = (x) => structuredClone(x);
  const { state, balls } = games[0];
  const setup = gameSetup(1, 10);

  it('passes an honest game', () => {
    assert.deepEqual(auditGame(setup, balls, state), { ok: true, balls: balls.length, from: 1, to: balls.length, problems: [] });
  });
  it('catches a missing ball', () => {
    assert.match(auditGame(setup, balls.filter((b) => b.seq !== 10), state).problems[0], /#11 came after #9/);
  });
  it('catches a wrong score on one ball', () => {
    const forged = copy(balls);
    forged[7].score.runs += 1;
    assert.match(auditGame(setup, forged, state).problems[0], /#8: runs/);
  });
  it('catches a scorecard that does not match its balls', () => {
    const forged = copy(state);
    forged.innings[0].batters[0].runs += 4;
    assert.equal(auditGame(setup, balls, forged).ok, false);
  });
});
