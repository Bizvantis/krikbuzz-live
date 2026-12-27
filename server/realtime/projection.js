// Every server instance keeps a projection of the live match:
//   - the current game's scoreboard state (shared engine, replayed from balls)
//   - a ring buffer of the most recent balls, pre-serialised for the wire
// It consumes ball events from the bus strictly in seq order. If it ever sees
// a gap (seq jumps), it pauses and refills the missing balls from Postgres
// before going on, so neither the state nor the ring can skip a ball.
import { EventEmitter } from 'node:events';
import { applyBall, createGameState, overStarted, predictionWindow } from '../../shared/engine.js';
import { gameSetup } from '../../shared/teams.js';
import { query } from '../db/index.js';
import { log } from '../log.js';

export class MatchProjection extends EventEmitter {
  constructor({ matchId, maxOvers, ringSize }) {
    super();
    this.matchId = matchId;
    this.maxOvers = maxOvers;
    this.ringSize = ringSize;
    this.ring = []; // [{ seq, ball, wire }]
    this.state = null;
    this.lastBall = null;
    this.lastSeq = 0;
    this.queue = Promise.resolve();
    this.ready = false;
  }

  async load() {
    const { rows } = await query(
      'SELECT payload FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT $2',
      [this.matchId, this.ringSize],
    );
    const recent = rows.map((r) => r.payload).reverse();
    this.ring = recent.map((ball) => this.entry(ball));
    this.lastBall = recent[recent.length - 1] ?? null;
    this.lastSeq = this.lastBall?.seq ?? 0;
    this.state = await this.buildGameState(this.lastBall?.game ?? 1);
    const prev = await query(
      `SELECT payload FROM balls WHERE match_id = $1 AND payload ? 'result' ORDER BY seq DESC LIMIT 1`,
      [this.matchId],
    );
    if (prev.rows[0]) this.rememberResult(prev.rows[0].payload);
    this.ready = true;
  }

  rememberResult(ball) {
    const s = gameSetup(ball.game, this.maxOvers);
    this.lastResult = `Game ${ball.game}, ${s.teams[0].name} vs ${s.teams[1].name}: ${ball.result}`;
  }

  async buildGameState(game, upToSeq = Number.MAX_SAFE_INTEGER) {
    let state = createGameState(gameSetup(game, this.maxOvers));
    const { rows } = await query(
      'SELECT payload FROM balls WHERE match_id = $1 AND game = $2 AND seq <= $3 ORDER BY seq',
      [this.matchId, game, upToSeq],
    );
    for (const { payload } of rows) state = applyBall(state, payload).state;
    return state;
  }

  entry(ball) {
    return { seq: ball.seq, ball, wire: JSON.stringify(ball) };
  }

  /** Serialise ingestion so balls are applied one at a time, in order. */
  ingest(ball) {
    this.queue = this.queue.then(() => this.ingestOne(ball)).catch((err) => log.error('projection ingest failed', { err: err.message }));
    return this.queue;
  }

  async ingestOne(ball) {
    if (ball.seq <= this.lastSeq) return; // duplicate (e.g. Redis redelivery)
    if (ball.seq > this.lastSeq + 1) {
      log.warn('seq gap detected, refilling from db', { from: this.lastSeq, to: ball.seq });
      const { rows } = await query(
        'SELECT payload FROM balls WHERE match_id = $1 AND seq > $2 AND seq < $3 ORDER BY seq',
        [this.matchId, this.lastSeq, ball.seq],
      );
      for (const { payload } of rows) await this.applyOne(payload);
    }
    await this.applyOne(ball);
  }

  async applyOne(ball) {
    if (ball.seq <= this.lastSeq) return;
    if (this.state.game !== ball.game || this.state.status === 'complete') {
      this.state = createGameState(gameSetup(ball.game, this.maxOvers));
    }
    try {
      applyBall(this.state, ball);
    } catch (err) {
      // The ball is already stored, so the log can rebuild the state including
      // it. Awaited: the next ball must not be applied to a half-built state.
      log.error('projection apply failed, rebuilding state', { seq: ball.seq, err: err.message });
      this.state = await this.buildGameState(ball.game, ball.seq);
    }
    const e = this.entry(ball);
    this.ring.push(e);
    if (this.ring.length > this.ringSize) this.ring.splice(0, this.ring.length - this.ringSize);
    this.lastBall = ball;
    this.lastSeq = ball.seq;
    if (ball.result) this.rememberResult(ball);
    this.emit('ball', e);
  }

  /** AI commentary arrived for an earlier ball: patch the ring so replays carry it. */
  patchCommentary(seq, text, source) {
    const e = this.ring[seq - (this.ring[0]?.seq ?? 0)];
    if (e?.seq !== seq) return;
    e.ball = { ...e.ball, commentary: text, commentarySource: source };
    e.wire = JSON.stringify(e.ball);
  }

  /** Entries after `since` from memory, or null if the ring no longer covers it. */
  fromRing(since, limit = Infinity) {
    if (since >= this.lastSeq) return [];
    const first = this.ring[0]?.seq;
    if (first === undefined || since < first - 1) return null;
    // The ring has no gaps, so the position follows from the seq: no scan needed.
    const start = since - first + 1;
    return this.ring.slice(start, start + limit);
  }

  /** The same, from Postgres. */
  async pageFromDb(since, limit) {
    const { rows } = await query(
      'SELECT payload FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
      [this.matchId, since, limit],
    );
    return rows.map((r) => this.entry(r.payload));
  }

  /** Every entry after `since`, page by page, so a long history is never all in memory. */
  async *history(since, limit = Infinity, pageSize = 1000) {
    let cursor = since;
    let left = limit;
    while (left > 0) {
      const size = Math.min(pageSize, left);
      const page = this.fromRing(cursor, size) ?? (await this.pageFromDb(cursor, size));
      if (page.length) yield page;
      if (page.length < size) return;
      cursor = page[page.length - 1].seq;
      left -= page.length;
    }
  }

  /** The first over fans can still predict (shared logic with the browser). */
  predictionWindow() {
    return predictionWindow(this.state, this.lastBall);
  }

  overStarted(game, innings, over) {
    return overStarted(this.lastBall, game, innings, over);
  }
}
