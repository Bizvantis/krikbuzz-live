import { config } from '../config.js';
import { query } from '../db/index.js';
import { HttpError } from '../http.js';
import { moderate } from '../ai/moderation.js';

export function createChatService({ bus, rateLimiter }) {
  return {
    /** Rate limit first (cheap), then moderation, then store, then fan out. */
    async post(user, matchId, text) {
      const clean = text.replace(/\s+/g, ' ').trim();
      if (!clean) throw new HttpError(400, 'Message cannot be empty');

      const rl = await rateLimiter.hit(`chat:${user.id}`);
      if (!rl.allowed) {
        const retryAfter = Math.max(1, Math.ceil(rl.retryAfterMs / 1000));
        throw new HttpError(429, `Slow down: max ${config.chat.limit} messages per ${config.chat.windowMs / 1000} seconds`, { retryAfter });
      }

      const verdict = await moderate(clean);
      if (!verdict.allowed) {
        await query(
          'INSERT INTO moderation_log (match_id, user_id, text, category, reason, source) VALUES ($1, $2, $3, $4, $5, $6)',
          [matchId, user.id, clean, verdict.category, verdict.reason ?? null, verdict.source],
        );
        throw new HttpError(422, 'Message blocked by moderation', { category: verdict.category, reason: verdict.reason });
      }

      const { rows } = await query(
        'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, created_at',
        [matchId, user.id, clean],
      );
      const message = { id: rows[0].id, matchId, user: { id: user.id, name: user.name }, text: clean, ts: rows[0].created_at };
      await bus.publish({ kind: 'chat', matchId, message });
      return message;
    },

    async recent(matchId, limit = 50) {
      const { rows } = await query(
        `SELECT c.id, c.text, c.created_at, u.id AS user_id, u.name FROM chat_messages c
         JOIN users u ON u.id = c.user_id WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT $2`,
        [matchId, limit],
      );
      return rows.reverse().map((r) => ({ id: r.id, matchId, user: { id: r.user_id, name: r.name }, text: r.text, ts: r.created_at }));
    },
  };
}
