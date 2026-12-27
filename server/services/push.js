// Bonus: Web Push notifications for wickets (works with the app closed).
// Keys come from env, or are created on first boot and kept in the database:
// they must never change, because a browser subscription is tied to them.
// Dead subscriptions (404/410) are deleted as soon as the push service reports them.
import webpush from 'web-push';
import { config } from '../config.js';
import { query } from '../db/index.js';
import { log } from '../log.js';

export const pushEnabled = () => Boolean(config.push.publicKey && config.push.privateKey);

export async function initPush() {
  if (!pushEnabled()) {
    // If two instances boot together, one insert wins and both read that one back.
    await query(`INSERT INTO app_settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`, [webpush.generateVAPIDKeys()]);
    const { rows } = await query(`SELECT value FROM app_settings WHERE key = 'vapid'`);
    Object.assign(config.push, { publicKey: rows[0].value.publicKey, privateKey: rows[0].value.privateKey });
  }
  webpush.setVapidDetails(config.push.subject, config.push.publicKey, config.push.privateKey);
}

export async function saveSubscription({ subscription, userId, matchId }) {
  await query(
    `INSERT INTO push_subscriptions (endpoint, user_id, match_id, subscription) VALUES ($1, $2, $3, $4)
     ON CONFLICT (endpoint) DO UPDATE SET subscription = EXCLUDED.subscription, match_id = EXCLUDED.match_id`,
    [subscription.endpoint, userId, matchId, subscription],
  );
}

export async function removeSubscription(endpoint) {
  await query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

export async function notifyWicket(ball) {
  if (!pushEnabled()) return;
  const { rows } = await query('SELECT endpoint, subscription FROM push_subscriptions WHERE match_id = $1', [ball.matchId]);
  const payload = JSON.stringify({
    title: `WICKET! ${ball.wicket.playerOut} is out`,
    body: `${ball.score.team} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs} ov). ${ball.commentary}`,
    tag: `wicket-${ball.seq}`,
    url: '/',
  });
  // Small concurrency cap so a big subscriber list doesn't open thousands of sockets at once.
  const queue = [...rows];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      try {
        await webpush.sendNotification(r.subscription, payload, { TTL: 60 });
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) await removeSubscription(r.endpoint);
        else log.warn('push failed', { status: err.statusCode, err: err.message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(10, rows.length) }, worker));
}
