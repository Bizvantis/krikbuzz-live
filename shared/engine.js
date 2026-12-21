// The scoring engine: a pure reducer from (state, ball) -> state.
// The ball log is the source of truth; every scoreboard (server snapshot,
// simulator, browser) is a projection produced by replaying balls through here.
// No Node or browser APIs are used, so the same file runs in both places.

export const BUCKETS = ['0-5', '6-10', '11+'];

export function bucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 for the right bucket, 3 for the adjacent ("next") bucket, else 0. */
export function predictionPoints(predictedBucket, actualRuns) {
  const actual = BUCKETS.indexOf(bucketForRuns(actualRuns));
  const predicted = BUCKETS.indexOf(predictedBucket);
  if (predicted < 0) return 0;
  if (predicted === actual) return 10;
  if (Math.abs(predicted - actual) === 1) return 3;
  return 0;
}

export const formatOvers = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

/** Runs per over, computed from legal balls only, rounded to 2dp. */
export const runRate = (runs, legalBalls) =>
  legalBalls ? Math.round((runs * 600) / legalBalls) / 100 : 0;

const makeBatter = (name) => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: null });
const makeBowler = (name) => ({ name, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, wides: 0, noBalls: 0, dots: 0 });

function newInnings(number, teams, battingTeam) {
  const order = teams[battingTeam].players.map((p) => p.name);
  return {
    number,
    battingTeam,
    bowlingTeam: 1 - battingTeam,
    order,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wd: 0, nb: 0, lb: 0, b: 0 },
    batters: [makeBatter(order[0]), makeBatter(order[1])],
    bowlers: [],
    striker: order[0],
    nonStriker: order[1],
    nextBatter: 2,
    fow: [],
    overs: [],
    partnership: { runs: 0, balls: 0 },
    freeHit: false,
    complete: false,
  };
}

export function createGameState(setup) {
  const teams = setup.teams.map((t) => ({
    key: t.key,
    name: t.name,
    short: t.short,
    color: t.color,
    players: t.players,
  }));
  return {
    game: setup.game,
    maxOvers: setup.maxOvers,
    venue: setup.venue,
    toss: setup.toss,
    teams,
    innings: [newInnings(1, teams, setup.battingFirst)],
    target: null,
    status: 'live',
    result: null,
    lastSeq: null,
  };
}

export const currentInnings = (state) => state.innings[state.innings.length - 1];

const extrasTotal = (e) => e.wd + e.nb + e.lb + e.b;

function findOrAdd(list, name, make) {
  let item = list.find((x) => x.name === name);
  if (!item) {
    item = make(name);
    list.push(item);
  }
  return item;
}

export function dismissalText(w, bowler) {
  switch (w.kind) {
    case 'caught':
      return w.fielder === bowler ? `c & b ${bowler}` : `c ${w.fielder} b ${bowler}`;
    case 'bowled':
      return `b ${bowler}`;
    case 'lbw':
      return `lbw b ${bowler}`;
    case 'stumped':
      return `st ${w.fielder} b ${bowler}`;
    case 'run out':
      return `run out (${w.fielder})`;
    default:
      return w.kind;
  }
}

/** Short label for a ball chip: "W", "4", "6", "•", "wd", "nb+4", "2lb"... */
export function ballLabel(ball) {
  if (ball.wicket) return 'W';
  const ex = ball.extra;
  if (ex) {
    if (ex.type === 'wd') return ex.runs > 1 ? `wd+${ex.runs - 1}` : 'wd';
    if (ex.type === 'nb') return ball.runs ? `nb+${ball.runs}` : 'nb';
    return `${ex.runs}${ex.type}`;
  }
  return ball.runs === 0 ? '•' : String(ball.runs);
}

/**
 * Apply one delivery. Mutates and returns `state` plus a list of events.
 * Callers that need the old state should pass a structuredClone.
 */
export function applyBall(state, ball) {
  if (state.status === 'complete') throw new Error('game already complete');
  const inn = currentInnings(state);
  if (ball.innings !== inn.number) {
    throw new Error(`ball is for innings ${ball.innings} but innings ${inn.number} is in progress`);
  }
  const events = { overComplete: null, inningsComplete: null, gameComplete: false, wicket: !!ball.wicket };

  const ex = ball.extra || null;
  const exRuns = ex ? ex.runs : 0;
  const total = ball.runs + exRuns;
  const isWide = ex?.type === 'wd';
  const isNoBall = ex?.type === 'nb';
  const legal = !isWide && !isNoBall;
  const overIndex = Math.floor(inn.legalBalls / 6);

  let over = inn.overs[inn.overs.length - 1];
  if (!over || over.over !== overIndex) {
    over = { over: overIndex, bowler: ball.bowler, runs: 0, bowlerRuns: 0, wickets: 0, balls: [] };
    inn.overs.push(over);
  }

  const batter = findOrAdd(inn.batters, ball.batter, makeBatter);
  const bowler = findOrAdd(inn.bowlers, ball.bowler, makeBowler);

  // Team score and extras.
  inn.runs += total;
  if (ex) inn.extras[ex.type] += exRuns;

  // Batter: a wide is not a ball faced; runs off the bat only.
  if (!isWide) batter.balls += 1;
  batter.runs += ball.runs;
  if (ball.runs === 4) batter.fours += 1;
  if (ball.runs === 6) batter.sixes += 1;

  // Bowler is charged bat runs + wides + no-balls, never byes/leg-byes.
  const charged = ball.runs + (isWide || isNoBall ? exRuns : 0);
  bowler.runs += charged;
  if (isWide) bowler.wides += exRuns;
  if (isNoBall) bowler.noBalls += 1;
  if (legal) {
    inn.legalBalls += 1;
    bowler.legalBalls += 1;
    if (total === 0) bowler.dots += 1;
  }

  over.runs += total;
  over.bowlerRuns += charged;
  over.balls.push(ballLabel(ball));
  inn.partnership.runs += total;
  if (legal) inn.partnership.balls += 1;

  // Strike rotation from runs actually run.
  let ran = ball.runs;
  if (ex?.type === 'lb' || ex?.type === 'b') ran = exRuns;
  if (isWide) ran = exRuns - 1;
  if (ran % 2 === 1) [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];

  // Free hit: set by a no-ball, cleared by the next legal delivery.
  if (isNoBall) inn.freeHit = true;
  else if (legal) inn.freeHit = false;

  if (ball.wicket) {
    const w = ball.wicket;
    const out = findOrAdd(inn.batters, w.playerOut, makeBatter);
    out.out = true;
    out.howOut = dismissalText(w, ball.bowler);
    if (w.kind !== 'run out') bowler.wickets += 1;
    inn.wickets += 1;
    over.wickets += 1;
    inn.fow.push({ wicket: inn.wickets, runs: inn.runs, overs: formatOvers(inn.legalBalls), player: w.playerOut });
    inn.partnership = { runs: 0, balls: 0 };
    if (inn.wickets < 10) {
      const incoming = inn.order[inn.nextBatter];
      inn.nextBatter += 1;
      inn.batters.push(makeBatter(incoming));
      if (inn.striker === w.playerOut) inn.striker = incoming;
      else inn.nonStriker = incoming;
    }
  }

  const maxBalls = state.maxOvers * 6;
  const overDone = legal && inn.legalBalls % 6 === 0;
  if (overDone) {
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
    if (over.bowlerRuns === 0) bowler.maidens += 1;
  }

  const chased = inn.number === 2 && inn.runs >= state.target;
  const inningsDone = inn.wickets >= 10 || inn.legalBalls >= maxBalls || chased;

  if (overDone || inningsDone) {
    over.complete = true;
    events.overComplete = { innings: inn.number, over: overIndex, runs: over.runs };
  }

  if (inningsDone) {
    inn.complete = true;
    events.inningsComplete = inn.number;
    if (inn.number === 1) {
      state.target = inn.runs + 1;
      state.innings.push(newInnings(2, state.teams, inn.bowlingTeam));
    } else {
      state.status = 'complete';
      state.result = resultText(state, inn);
      events.gameComplete = true;
    }
  }

  state.lastSeq = ball.seq ?? state.lastSeq;
  return { state, events };
}

function resultText(state, inn) {
  const chasing = state.teams[inn.battingTeam].name;
  const defending = state.teams[inn.bowlingTeam].name;
  if (inn.runs >= state.target) {
    const wkts = 10 - inn.wickets;
    const left = state.maxOvers * 6 - inn.legalBalls;
    return `${chasing} won by ${wkts} wicket${wkts === 1 ? '' : 's'} (${left} ball${left === 1 ? '' : 's'} left)`;
  }
  if (inn.runs === state.target - 1) return 'Match tied';
  const margin = state.target - 1 - inn.runs;
  return `${defending} won by ${margin} run${margin === 1 ? '' : 's'}`;
}

/** Compact score line for one innings; embedded in every ball message. */
export function scoreLine(state, inningsNumber) {
  const inn = state.innings[inningsNumber - 1];
  const line = {
    innings: inn.number,
    team: state.teams[inn.battingTeam].short,
    runs: inn.runs,
    wickets: inn.wickets,
    legalBalls: inn.legalBalls,
    overs: formatOvers(inn.legalBalls),
    runRate: runRate(inn.runs, inn.legalBalls),
    extras: extrasTotal(inn.extras),
  };
  if (inn.number === 2 && state.target) {
    const ballsLeft = state.maxOvers * 6 - inn.legalBalls;
    const need = Math.max(0, state.target - inn.runs);
    line.target = state.target;
    line.need = need;
    line.ballsLeft = ballsLeft;
    line.requiredRate = ballsLeft > 0 ? Math.round((need * 600) / ballsLeft) / 100 : null;
  }
  return line;
}

export function bowlerFigures(b) {
  return {
    ...b,
    overs: formatOvers(b.legalBalls),
    economy: runRate(b.runs, b.legalBalls),
  };
}

export function strikeRate(b) {
  return b.balls ? Math.round((b.runs * 10000) / b.balls) / 100 : 0;
}

/**
 * The first over fans can still predict: the next over that has had no
 * delivery yet. Returns { game, innings, over } or null when nothing is left.
 */
export function predictionWindow(state, lastBall) {
  if (!state) return null;
  if (state.status === 'complete') return { game: state.game + 1, innings: 1, over: 0 };
  const inn = currentInnings(state);
  const overIndex = Math.floor(inn.legalBalls / 6);
  const inProgress = !!lastBall && lastBall.game === state.game && lastBall.innings === inn.number && lastBall.over === overIndex;
  const nextOver = inProgress ? overIndex + 1 : overIndex;
  if (nextOver >= state.maxOvers) return inn.number === 1 ? { game: state.game, innings: 2, over: 0 } : null;
  return { game: state.game, innings: inn.number, over: nextOver };
}

/** Has (game, innings, over) already had at least one delivery? */
export function overStarted(lastBall, game, innings, over) {
  if (!lastBall) return false;
  if (game !== lastBall.game) return game < lastBall.game;
  if (innings !== lastBall.innings) return innings < lastBall.innings;
  return over <= lastBall.over;
}

/** Rebuild a game's state from its setup and its balls in seq order. */
export function replayGame(setup, balls) {
  let state = createGameState(setup);
  for (const ball of balls) state = applyBall(state, ball).state;
  return state;
}

export { extrasTotal };
