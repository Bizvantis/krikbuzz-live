// Boot sequence: DB -> schema -> seeds -> bus -> projection -> WS hub ->
// leader election (the winner runs the simulator) -> HTTP.
import http from 'node:http';
import { config } from './config.js';
import { log } from './log.js';
import { migrate, pool, query, waitForDb } from './db/index.js';
import { createBus } from './realtime/bus.js';
import { MatchProjection } from './realtime/projection.js';
import { createHub } from './realtime/hub.js';
import { createPresence } from './realtime/presence.js';
import { createPredictionService } from './services/predictions.js';
import { createChatService } from './services/chat.js';
import { createRateLimiter } from './services/rateLimiter.js';
import { seedUsers } from './services/auth.js';
import { initPush } from './services/push.js';
import { initSigner } from './ai/signer.js';
import { startKeepAwake } from './keepAwake.js';
import { createCommentator, commentaryStats } from './ai/commentary.js';
import { aiStats, checkModels, latencyP50, llmEnabled, pausedModels } from './ai/llm.js';
import { askStats } from './ai/ask.js';
import { moderationStats } from './ai/moderation.js';
import { Simulator } from './sim/simulator.js';
import { runWhenLeader } from './sim/leader.js';
import { createApp } from './app.js';

const MATCH_ID = config.sim.matchId;
const LEADER_LOCK_KEY = 727001;

async function main() {
  await waitForDb();
  await migrate();
  await query(
    `INSERT INTO matches (id, title, max_overs) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
    [MATCH_ID, 'Krikbuzz Live demo match', config.sim.maxOvers],
  );
  await seedUsers();
  await initPush();
  await initSigner();

  const bus = createBus({ redisUrl: config.redisUrl, instanceId: config.instanceId });
  const projection = new MatchProjection({ matchId: MATCH_ID, maxOvers: config.sim.maxOvers, ringSize: config.ws.ringSize });
  await projection.load();
  const projections = new Map([[MATCH_ID, projection]]);

  const stats = { wsConnections: 0, ballsBroadcast: 0, replayedBalls: 0, slowConsumersDropped: 0 };
  const server = http.createServer();
  const hub = createHub({ server, projections, config, stats });
  const presence = createPresence({
    redis: bus.redis,
    instanceId: config.instanceId,
    localCount: () => hub.connectionCount(),
    onUpdate: (watching) => hub.broadcastExtra(MATCH_ID, { type: 'presence', watching }),
  });

  const predictions = createPredictionService({ projections });
  const rateLimiter = createRateLimiter({ redis: bus.redis, limit: config.chat.limit, windowMs: config.chat.windowMs, prefix: 'chat' });
  const chat = createChatService({ bus, rateLimiter });

  const commentator = createCommentator({
    viewerCount: () => presence.total(),
    async onCommentary(ball, text) {
      await query(
        `UPDATE balls SET payload = jsonb_set(jsonb_set(payload, '{commentary}', to_jsonb($3::text)), '{commentarySource}', '"ai"')
         WHERE match_id = $1 AND seq = $2`,
        [ball.matchId, ball.seq, text],
      );
      await bus.publish({ kind: 'commentary', matchId: ball.matchId, seq: ball.seq, text, source: 'ai' });
    },
  });

  let simulator = null;
  const leader = config.sim.enabled
    ? runWhenLeader({
        pool,
        lockKey: LEADER_LOCK_KEY,
        async onElected() {
          simulator = new Simulator({
            matchId: MATCH_ID,
            maxOvers: config.sim.maxOvers,
            ballMs: config.sim.ballMs,
            bus,
            predictions,
            commentator,
            retentionHours: config.ballRetentionHours,
          });
          await simulator.load();
          simulator.start();
        },
        onDemoted() {
          simulator?.stop();
          simulator = null;
        },
      })
    : null;

  // Everything that crosses instances arrives here, including our own events.
  bus.onEvent((evt) => {
    const p = projections.get(evt.matchId);
    if (!p) return;
    switch (evt.kind) {
      case 'ball':
        p.ingest(evt.ball);
        break;
      case 'commentary':
        p.patchCommentary(evt.seq, evt.text, evt.source);
        hub.broadcastExtra(evt.matchId, { type: 'commentary', seq: evt.seq, text: evt.text, source: evt.source });
        break;
      case 'chat':
        hub.broadcastExtra(evt.matchId, { type: 'chat', ...evt.message });
        break;
      case 'leaderboard':
        hub.broadcastExtra(evt.matchId, { type: 'leaderboard', entries: evt.entries });
        break;
      case 'over_result':
        hub.broadcastExtra(evt.matchId, { type: 'over_result', game: evt.game, innings: evt.innings, over: evt.over, runs: evt.runs, bucket: evt.bucket });
        break;
      case 'summary':
        hub.broadcastExtra(evt.matchId, { type: 'summary', ...evt.summary });
        break;
      case 'control':
        if (simulator?.matchId === evt.matchId) simulator.control(evt.command).catch(() => {});
        break;
      default:
        break;
    }
  });

  const app = createApp({
    projections,
    predictions,
    chat,
    bus,
    hub,
    presence,
    leader,
    stats,
    getSimulator: () => simulator,
    aiStatus: () => ({
      enabled: llmEnabled(),
      pausedModels: pausedModels(),
      missingModels: aiStats.missingModels,
      calls: aiStats.calls,
      failures: aiStats.failures,
      rateLimited: aiStats.rateLimited,
      p50LatencyMs: latencyP50(),
      byPurpose: aiStats.byPurpose,
      commentary: commentaryStats,
      ask: askStats,
      moderation: moderationStats,
    }),
  });
  server.on('request', app);
  server.listen(config.port, () => log.info('krikbuzz live listening', { port: config.port, instance: config.instanceId, bus: bus.kind }));

  checkModels();
  startKeepAwake();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down', { signal });
    simulator?.stop();
    hub.close();
    presence.stop();
    server.close();
    await leader?.stop();
    await bus.close();
    await pool.end().catch(() => {});
    process.exit(0);
  };
  // A stray rejection in a side job (push, summary...) must not end the match.
  process.on('unhandledRejection', (err) => log.error('unhandled rejection', { err: err?.message ?? String(err) }));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  log.error('fatal startup error', { err: err.message, stack: err.stack });
  process.exit(1);
});
