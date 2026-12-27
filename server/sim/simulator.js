// The ball simulator: drives the always-live "demo" match, one delivery every
// SIM_BALL_MS (default 2.5s, always <= 3s), looping into a new game forever.
//
// Per delivery: decide outcome -> apply to a copy of the state -> INSERT into
// Postgres -> only then commit the state and publish. Persist-then-publish
// means a fan can never see a ball that a reconnect replay wouldn't return.
// Everything slow (prediction scoring, AI commentary, summaries, push) runs
// after publishing and never delays the next ball.
import { applyBall, ballLabel, createGameState, currentInnings, replayGame, scoreLine, bucketForRuns } from '../../shared/engine.js';
import { gameSetup } from '../../shared/teams.js';
import { query } from '../db/index.js';
import { log } from '../log.js';
import { templateCommentary } from '../ai/templates.js';
import { inningsFacts } from '../ai/facts.js';
import { summariseInnings } from '../ai/summary.js';
import { notifyWicket } from '../services/push.js';
import { bowlerForNextBall, decideOutcome } from './outcomes.js';

export class Simulator {
  constructor({ matchId, maxOvers, ballMs, bus, predictions, commentator, retentionHours = 0 }) {
    Object.assign(this, { matchId, maxOvers, ballMs, bus, predictions, commentator, retentionHours });
    this.state = null;
    this.lastSeq = 0;
    this.timer = null;
    this.running = false;
    this.busy = false;
    this.forcedNext = null;
    this.pausedUntil = 0;
    this.burstLeft = 0;
    this.stats = { bowled: 0, lastBallAt: null, maxGapMs: 0 };
  }

  /** Rebuild state from the ball log: the log is the source of truth. */
  async load() {
    const { rows } = await query('SELECT seq, game FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1', [this.matchId]);
    this.lastSeq = rows[0]?.seq ?? 0;
    const game = rows[0]?.game ?? 1;
    const balls = (await query('SELECT payload FROM balls WHERE match_id = $1 AND game = $2 ORDER BY seq', [this.matchId, game])).rows.map((r) => r.payload);
    this.state = replayGame(gameSetup(game, this.maxOvers), balls);
    log.info('simulator loaded', { matchId: this.matchId, lastSeq: this.lastSeq, game, balls: balls.length });
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule(this.ballMs);
    if (this.retentionHours > 0) {
      this.retentionTimer = setInterval(() => this.prune().catch(() => {}), 60 * 60 * 1000);
      this.retentionTimer.unref();
    }
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    clearInterval(this.retentionTimer);
  }

  schedule(delay) {
    clearTimeout(this.timer);
    if (!this.running) return;
    this.timer = setTimeout(() => this.loop(), delay);
  }

  async loop() {
    if (!this.running) return;
    if (Date.now() < this.pausedUntil) return this.schedule(250);
    const started = Date.now();
    try {
      await this.bowl();
    } catch (err) {
      log.error('bowl failed', { err: err.message });
      if (err.code === '23505') await this.load(); // seq taken: someone else wrote, resync
    }
    const interval = this.burstLeft > 0 ? (this.burstLeft--, 150) : this.ballMs;
    this.schedule(Math.max(0, interval - (Date.now() - started)));
  }

  async bowl() {
    if (this.busy) return null;
    this.busy = true;
    try {
      if (this.state.status === 'complete') {
        this.state = createGameState(gameSetup(this.state.game + 1, this.maxOvers));
      }
      const state = this.state;
      const inn = currentInnings(state);
      const bowler = bowlerForNextBall(state);
      const forced = this.forcedNext;
      this.forcedNext = null;
      const outcome = decideOutcome(state, bowler, Math.random, forced);
      const before = inn.legalBalls;
      const legal = !outcome.extra || (outcome.extra.type !== 'wd' && outcome.extra.type !== 'nb');

      const ball = {
        type: 'ball',
        matchId: this.matchId,
        seq: this.lastSeq + 1,
        game: state.game,
        innings: inn.number,
        over: Math.floor(before / 6),
        ball: (before % 6) + 1,
        legal,
        batter: inn.striker,
        nonStriker: inn.nonStriker,
        bowler,
        runs: outcome.runs,
        extra: outcome.extra,
        wicket: outcome.wicket,
        freeHit: inn.freeHit,
        ts: Date.now(),
      };
      ball.label = ballLabel(ball);

      const next = structuredClone(state);
      const { events } = applyBall(next, ball);
      ball.score = scoreLine(next, ball.innings);
      if (events.overComplete) ball.overEnd = { runs: events.overComplete.runs, bucket: bucketForRuns(events.overComplete.runs) };
      if (events.inningsComplete) ball.inningsEnd = true;
      if (events.gameComplete) ball.result = next.result;
      ball.commentary = templateCommentary(ball);
      ball.commentarySource = 'template';

      await query('INSERT INTO balls (match_id, seq, game, innings, over_no, payload) VALUES ($1, $2, $3, $4, $5, $6)', [
        this.matchId,
        ball.seq,
        ball.game,
        ball.innings,
        ball.over,
        ball,
      ]);
      this.state = next;
      this.lastSeq = ball.seq;
      const now = Date.now();
      if (this.stats.lastBallAt) this.stats.maxGapMs = Math.max(this.stats.maxGapMs, now - this.stats.lastBallAt);
      this.stats.lastBallAt = now;
      this.stats.bowled += 1;

      await this.bus.publish({ kind: 'ball', matchId: this.matchId, ball });
      this.afterBall(ball, events, next).catch((err) => log.error('afterBall failed', { err: err.message }));
      return ball;
    } finally {
      this.busy = false;
    }
  }

  async afterBall(ball, events, state) {
    this.commentator?.enqueue(ball);
    if (ball.wicket) notifyWicket(ball).catch((err) => log.warn('wicket push failed', { err: err.message }));

    if (events.overComplete) {
      const { innings, over, runs } = events.overComplete;
      const scored = await this.predictions.scoreOver(this.matchId, { game: ball.game, innings, over, runs });
      await this.bus.publish({ kind: 'over_result', matchId: this.matchId, game: ball.game, innings, over, runs, bucket: bucketForRuns(runs), scored });
      const board = await this.predictions.leaderboard(this.matchId, { limit: 10 });
      await this.bus.publish({ kind: 'leaderboard', matchId: this.matchId, entries: board.entries });
    }

    if (events.inningsComplete) {
      await this.predictions.voidUnplayed(this.matchId, { game: ball.game, innings: ball.innings, afterOver: ball.over });
      const inn = state.innings[ball.innings - 1];
      this.summarise(ball, state, inn).catch((err) => log.warn('summary failed', { err: err.message }));
    }
    if (events.gameComplete) {
      await this.predictions.voidUnplayed(this.matchId, { game: ball.game });
    }
  }

  async summarise(ball, state, inn) {
    const facts = inningsFacts(state, inn);
    const s = await summariseInnings(facts, {
      result: ball.result ?? null,
      squads: Object.fromEntries(state.teams.map((t) => [t.name, t.players.map((p) => p.name)])),
    });
    await query(
      `INSERT INTO innings_summaries (match_id, game, innings, summary, highlights, source) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING`,
      [this.matchId, ball.game, inn.number, s.summary, JSON.stringify(s.highlights), s.source],
    );
    await this.bus.publish({
      kind: 'summary',
      matchId: this.matchId,
      summary: { game: ball.game, innings: inn.number, team: state.teams[inn.battingTeam].name, ...s },
    });
  }

  /** Admin controls behind POST /api/matches/:id/simulate. */
  async control({ action = 'bowl', outcome, seconds, balls, ballMs }) {
    switch (action) {
      case 'bowl':
      case 'force': {
        if (action === 'force') this.forcedNext = outcome;
        const ball = await this.bowl();
        this.schedule(this.ballMs); // restart the clock after a manual ball
        return { action, ball };
      }
      case 'pause': {
        // Capped so the "always live" demo can never be left switched off.
        const s = Math.min(60, Math.max(1, seconds ?? 30));
        this.pausedUntil = Date.now() + s * 1000;
        return { action, resumesAt: new Date(this.pausedUntil).toISOString() };
      }
      case 'resume':
        this.pausedUntil = 0;
        this.schedule(0);
        return { action };
      case 'burst':
        this.burstLeft = Math.min(60, Math.max(1, balls ?? 12));
        this.schedule(0);
        return { action, balls: this.burstLeft };
      case 'speed':
        this.ballMs = Math.min(3000, Math.max(500, ballMs ?? 2500));
        return { action, ballMs: this.ballMs };
      default:
        return { error: `unknown action ${action}` };
    }
  }

  async prune() {
    const { rowCount } = await query(
      `DELETE FROM balls WHERE match_id = $1 AND created_at < now() - ($2 || ' hours')::interval AND game < $3`,
      [this.matchId, String(this.retentionHours), this.state.game],
    );
    if (rowCount) log.info('pruned old balls', { rowCount });
  }
}
