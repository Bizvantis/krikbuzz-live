// HTTP API. Route paths and payloads follow the required contract exactly.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from './config.js';
import { HttpError, errorHandler, parse } from './http.js';
import { authOptional, login, requireAuth, requireRole, signup } from './services/auth.js';
import { askMatch } from './ai/ask.js';
import { matchFacts } from './ai/facts.js';
import { publicKey } from './ai/signer.js';
import { pushEnabled, saveSubscription, removeSubscription } from './services/push.js';
import { query } from './db/index.js';
import { FORCEABLE } from './sim/outcomes.js';
import { BUCKETS } from '../shared/engine.js';

const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/dist');

// Control characters (including NUL, which Postgres rejects) never belong in a name or a message.
const plainText = (schema) => schema.transform((s) => s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]+/g, ' ').trim());
// "4" is fine for clients that send form values; null, true and "" are not numbers.
const integer = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int());

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  // bcrypt only reads the first 72 bytes, so longer passwords are refused, not truncated.
  password: z.string().min(6, 'must be at least 6 characters').refine((p) => Buffer.byteLength(p) <= 72, 'must be at most 72 bytes'),
  name: plainText(z.string()).pipe(z.string().min(1).max(40)),
});
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(128) });
const predictionSchema = z.object({
  innings: integer.pipe(z.number().min(1).max(2)),
  over: integer.pipe(z.number().min(0)),
  bucket: z.enum(BUCKETS),
});
const chatSchema = z.object({ text: plainText(z.string().max(config.chat.maxLength, `max ${config.chat.maxLength} characters`)) });
const askSchema = z.object({ question: plainText(z.string().max(300)).pipe(z.string().min(2)) });
const simulateSchema = z
  .object({
    action: z.enum(['bowl', 'force', 'pause', 'resume', 'burst', 'speed']).default('bowl'),
    outcome: z.enum(FORCEABLE).optional(),
    seconds: z.number().int().min(1).max(60).optional(),
    balls: z.number().int().min(1).max(60).optional(),
    ballMs: z.number().int().min(500).max(3000).optional(),
  })
  .refine((b) => b.action !== 'force' || b.outcome, { message: 'outcome is required for action "force"' });

export function createApp({ projections, predictions, chat, bus, hub, presence, getSimulator, leader, stats, aiStatus }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          imgSrc: ["'self'", 'data:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          workerSrc: ["'self'"],
          manifestSrc: ["'self'"],
        },
      },
    }),
  );
  app.use(compression());
  app.use(express.json({ limit: '16kb' }));
  if (config.corsOrigin) {
    app.use((req, res, next) => {
      res.set('access-control-allow-origin', config.corsOrigin);
      res.set('access-control-allow-headers', 'authorization, content-type');
      res.set('access-control-allow-methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }
  app.use('/api', authOptional);

  // Per IP, and in India thousands of phones share one carrier-grade NAT address.
  // So signup is generous, and login counts only failures: password guessing is
  // slowed down without locking out a stadium full of real fans.
  const perMinute = (limit, error, extra = {}) =>
    rateLimit({ windowMs: 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error }, ...extra });
  const signupLimiter = perMinute(300, 'Too many new accounts from this network, try again in a minute');
  const loginLimiter = perMinute(30, 'Too many failed logins, try again in a minute', { skipSuccessfulRequests: true });
  const askLimiter = perMinute(60, 'Too many questions, try again in a minute');

  const matchOr404 = (id) => {
    const p = projections.get(id);
    if (!p) throw new HttpError(404, 'Match not found');
    return p;
  };

  const matchInfo = (p) => {
    const s = p.state;
    const inn = s.innings[s.innings.length - 1];
    return {
      id: p.matchId,
      title: `${s.teams[0].name} vs ${s.teams[1].name}`,
      status: 'live',
      format: `T${s.maxOvers}`,
      game: s.game,
      venue: s.venue,
      teams: s.teams.map(({ key, name, short, color }) => ({ key, name, short, color })),
      score: p.lastBall?.score ?? null,
      currentInnings: inn.number,
      latestSeq: p.lastSeq,
    };
  };

  // ---------- health ----------
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  app.get('/api/stats', (_req, res) => {
    const sim = getSimulator();
    const p = projections.get('demo');
    res.json({
      instance: config.instanceId,
      leader: leader?.status().leader ?? false,
      bus: bus.kind,
      socketsOnThisInstance: hub.connectionCount(),
      watching: presence.total(),
      latestSeq: p?.lastSeq ?? 0,
      game: p?.state.game,
      ballMs: sim?.ballMs ?? config.sim.ballMs,
      simulator: sim ? { ...sim.stats, paused: Date.now() < sim.pausedUntil } : null,
      realtime: stats,
      ai: aiStatus(),
      uptimeSec: Math.round(process.uptime()),
    });
  });

  // ---------- auth ----------
  app.post('/api/auth/signup', signupLimiter, async (req, res) => {
    res.status(201).json(await signup(parse(signupSchema, req.body)));
  });
  app.post('/api/auth/login', loginLimiter, async (req, res) => {
    res.json(await login(parse(loginSchema, req.body)));
  });
  app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: req.user }));

  // ---------- matches & balls ----------
  app.get('/api/matches', (_req, res) => {
    res.json({ matches: [...projections.values()].map(matchInfo) });
  });

  app.get('/api/matches/:id', (req, res) => {
    const p = matchOr404(req.params.id);
    res.json({
      match: matchInfo(p),
      latestSeq: p.lastSeq,
      state: p.state,
      balls: p.ring.filter((e) => e.ball.game === p.state.game).map((e) => e.ball),
      predictionWindow: p.predictionWindow(),
      lastResult: p.lastResult ?? null,
    });
  });

  app.get('/api/matches/:id/balls', async (req, res) => {
    const p = matchOr404(req.params.id);
    const since = req.query.since === undefined ? 0 : Number(req.query.since);
    if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'since must be a non-negative integer');
    // The contract says "every ball after seq", so there is no silent cap: the
    // reply is streamed page by page and memory stays flat however long it is.
    // Clients that want pages pass ?limit= and follow hasMore.
    const limit = req.query.limit === undefined ? Infinity : Math.max(1, Math.floor(Number(req.query.limit)) || 1);
    let last = since;
    const closed = new Promise((resolve) => res.once('close', resolve));
    res.type('json').write('{"balls":[');
    for await (const page of p.history(since, limit)) {
      if (res.destroyed) return;
      const ok = res.write((last === since ? '' : ',') + page.map((e) => e.wire).join(','));
      last = page[page.length - 1].seq;
      if (!ok) await Promise.race([new Promise((resolve) => res.once('drain', resolve)), closed]);
    }
    res.end(`],"latestSeq":${p.lastSeq},"hasMore":${last < p.lastSeq}}`);
  });

  // ---------- predictions ----------
  app.post('/api/matches/:id/predictions', requireAuth, async (req, res) => {
    matchOr404(req.params.id);
    const body = parse(predictionSchema, req.body);
    const prediction = await predictions.create(req.user, req.params.id, body);
    res.status(201).json({ prediction });
  });

  app.get('/api/matches/:id/predictions/me', requireAuth, async (req, res) => {
    const p = matchOr404(req.params.id);
    res.json({ predictions: await predictions.mine(req.user.id, req.params.id, p.state.game), window: p.predictionWindow() });
  });

  app.get('/api/matches/:id/leaderboard', async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    res.json(await predictions.leaderboard(req.params.id, { userId: req.user?.id ?? null, limit }));
  });

  // ---------- chat ----------
  app.get('/api/matches/:id/chat', async (req, res) => {
    matchOr404(req.params.id);
    res.json({ messages: await chat.recent(req.params.id, 50) });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    matchOr404(req.params.id);
    const { text } = parse(chatSchema, req.body);
    res.status(201).json({ message: await chat.post(req.user, req.params.id, text) });
  });

  // ---------- ask the match ----------
  app.post('/api/matches/:id/ask', askLimiter, async (req, res) => {
    const p = matchOr404(req.params.id);
    const { question } = parse(askSchema, req.body);
    const recent = p.ring.slice(-6).map((e) => e.ball).filter((b) => b.game === p.state.game);
    const facts = matchFacts(p.state, { previousResult: p.lastResult, recentBalls: recent });
    const result = await askMatch(question, facts, `${p.matchId}:${p.lastSeq}`);
    res.json({ ...result, asOfSeq: p.lastSeq });
  });

  app.get('/api/matches/:id/summaries', async (req, res) => {
    matchOr404(req.params.id);
    const { rows } = await query(
      `SELECT game, innings, summary, highlights, source, created_at FROM innings_summaries
       WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT 6`,
      [req.params.id],
    );
    res.json({ summaries: rows });
  });

  // ---------- admin ----------
  app.post('/api/matches/:id/simulate', requireRole('admin'), async (req, res) => {
    matchOr404(req.params.id);
    const command = parse(simulateSchema, req.body ?? {});
    const sim = getSimulator();
    if (sim && sim.matchId === req.params.id) {
      return res.json({ ok: true, instance: config.instanceId, ...(await sim.control(command)) });
    }
    // Another instance is the leader: hand the command over the bus.
    await bus.publish({ kind: 'control', matchId: req.params.id, command });
    res.status(202).json({ ok: true, forwarded: true });
  });

  // Our AI Worker reads this to check that requests really come from this server.
  app.get('/api/ai/public-key', (_req, res) => {
    if (!publicKey()) throw new HttpError(404, 'Request signing is off');
    res.json({ publicKey: publicKey() });
  });

  // ---------- push (bonus) ----------
  app.get('/api/push/key', (_req, res) => res.json({ enabled: pushEnabled(), publicKey: config.push.publicKey || null }));
  app.post('/api/push/subscribe', async (req, res) => {
    if (!pushEnabled()) throw new HttpError(503, 'Push notifications are not configured');
    const sub = req.body?.subscription;
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth || !/^https:\/\//.test(sub.endpoint)) {
      throw new HttpError(400, 'Invalid push subscription');
    }
    await saveSubscription({ subscription: sub, userId: req.user?.id ?? null, matchId: req.body.matchId || 'demo' });
    res.status(201).json({ ok: true });
  });
  app.post('/api/push/unsubscribe', async (req, res) => {
    if (req.body?.endpoint) await removeSubscription(req.body.endpoint);
    res.json({ ok: true });
  });

  app.use('/api', (_req, _res) => {
    throw new HttpError(404, 'Not found');
  });

  // ---------- web client ----------
  if (fs.existsSync(webDist)) {
    app.use(
      express.static(webDist, {
        setHeaders(res, file) {
          if (file.includes(`${path.sep}assets${path.sep}`)) res.set('cache-control', 'public, max-age=31536000, immutable');
          else res.set('cache-control', 'no-cache');
        },
      }),
    );
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.set('cache-control', 'no-cache');
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
