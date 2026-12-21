// Predictions: fans pick the runs bucket of an over before it starts.
//
// Locking is enforced twice:
//   1. At submit time against the in-memory projection (fast path, 409 if the
//      over already has a delivery).
//   2. At scoring time against Postgres: only predictions created strictly
//      before the over's first ball (clock_timestamp) can score; anything that
//      slipped in during the race is voided. So a prediction made after the
//      over started can never earn points, even on a lagging instance.
// "One per fan per over" is a UNIQUE constraint, so it holds under any concurrency.
import { BUCKETS, bucketForRuns } from '../../shared/engine.js';
import { query } from '../db/index.js';
import { HttpError } from '../http.js';

export function createPredictionService({ projections }) {
  function projectionFor(matchId) {
    const p = projections.get(matchId);
    if (!p) throw new HttpError(404, 'Match not found');
    return p;
  }

  return {
    async create(user, matchId, { innings, over, bucket }) {
      const projection = projectionFor(matchId);
      const window = projection.predictionWindow();
      if (!window) throw new HttpError(409, 'No more overs left to predict in this game', { code: 'NO_OPEN_OVER' });
      const game = window.game;
      if (over >= projection.maxOvers) throw new HttpError(400, `over must be between 0 and ${projection.maxOvers - 1}`);
      if (projection.overStarted(game, innings, over)) {
        throw new HttpError(409, 'Predictions for this over are locked: it has already started', {
          code: 'OVER_LOCKED',
          open: window,
        });
      }
      const { rows } = await query(
        `INSERT INTO predictions (match_id, game, innings, over_no, user_id, bucket)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (match_id, game, innings, over_no, user_id) DO NOTHING
         RETURNING id, game, innings, over_no, bucket, status, created_at`,
        [matchId, game, innings, over, user.id, bucket],
      );
      if (!rows.length) {
        throw new HttpError(409, 'You have already predicted this over', { code: 'ALREADY_PREDICTED' });
      }
      const r = rows[0];
      return { id: r.id, matchId, game: r.game, innings: r.innings, over: r.over_no, bucket: r.bucket, status: r.status, createdAt: r.created_at };
    },

    /** Score every pending prediction for a finished over. Returns how many were scored. */
    async scoreOver(matchId, { game, innings, over, runs }) {
      const actual = bucketForRuns(runs);
      const idx = BUCKETS.indexOf(actual);
      const adjacent = BUCKETS.filter((_, i) => Math.abs(i - idx) === 1);
      const { rowCount } = await query(
        `WITH first_ball AS (
           SELECT min(created_at) AS t FROM balls
           WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4
         )
         UPDATE predictions p SET
           status = CASE WHEN p.created_at < fb.t THEN 'scored' ELSE 'void' END,
           points = CASE WHEN p.created_at >= fb.t THEN 0
                         WHEN p.bucket = $5 THEN 10
                         WHEN p.bucket = ANY($6::text[]) THEN 3
                         ELSE 0 END,
           actual_runs = $7,
           scored_at = now()
         FROM first_ball fb
         WHERE p.match_id = $1 AND p.game = $2 AND p.innings = $3 AND p.over_no = $4 AND p.status = 'pending'`,
        [matchId, game, innings, over, actual, adjacent, runs],
      );
      return rowCount;
    },

    /** Overs that will never be bowled (innings ended early, game over) are voided. */
    async voidUnplayed(matchId, { game, innings = null, afterOver = -1 }) {
      if (innings === null) {
        await query(`UPDATE predictions SET status = 'void', scored_at = now() WHERE match_id = $1 AND game = $2 AND status = 'pending'`, [matchId, game]);
      } else {
        await query(
          `UPDATE predictions SET status = 'void', scored_at = now()
           WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no > $4 AND status = 'pending'`,
          [matchId, game, innings, afterOver],
        );
      }
    },

    async leaderboard(matchId, { userId = null, limit = 20 } = {}) {
      projectionFor(matchId);
      const { rows } = await query(
        `WITH totals AS (
           SELECT p.user_id, u.name,
                  SUM(p.points)::int AS points,
                  COUNT(*) FILTER (WHERE p.points = 10)::int AS exact,
                  COUNT(*)::int AS predictions
           FROM predictions p JOIN users u ON u.id = p.user_id
           WHERE p.match_id = $1 AND p.status = 'scored'
           GROUP BY p.user_id, u.name
         ), ranked AS (
           SELECT *, RANK() OVER (ORDER BY points DESC, exact DESC) AS rank FROM totals
         )
         SELECT * FROM ranked WHERE rank <= $2 OR user_id = $3
         ORDER BY rank, user_id`,
        [matchId, limit, userId ?? -1],
      );
      const entries = rows.map((r) => ({ rank: Number(r.rank), userId: r.user_id, name: r.name, points: r.points, exact: r.exact, predictions: r.predictions }));
      return {
        entries: entries.filter((e) => e.rank <= limit),
        me: userId ? entries.find((e) => e.userId === userId) ?? null : null,
      };
    },

    async mine(userId, matchId, game) {
      const { rows } = await query(
        `SELECT game, innings, over_no, bucket, status, points, actual_runs FROM predictions
         WHERE user_id = $1 AND match_id = $2 AND game >= $3 ORDER BY game, innings, over_no`,
        [userId, matchId, game],
      );
      return rows.map((r) => ({ game: r.game, innings: r.innings, over: r.over_no, bucket: r.bucket, status: r.status, points: r.points, actualRuns: r.actual_runs }));
    },
  };
}
