// Contract tests: run against any deployment.
//   BASE_URL=https://your-app.example.com ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run test:contract
// Defaults to http://localhost:8080. They exercise the exact required contract.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import WebSocket from 'ws';
import 'dotenv/config';
import { auditGame } from '../../shared/audit.js';
import { gameSetup } from '../../shared/teams.js';

const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const WS_BASE = BASE.replace(/^http/, 'ws');
const uid = () => Math.random().toString(36).slice(2, 10);

async function api(method, path, { body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, body: json };
}

async function newFan() {
  const email = `fan_${uid()}@test.dev`;
  const r = await api('POST', '/api/auth/signup', { body: { email, password: 'Sup3rSecret!', name: `Fan ${uid().slice(0, 4)}` } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { email, token: r.body.token, user: r.body.user };
}

/** Collect `type: "ball"` messages until `n` arrive or timeout. */
function collectBalls(url, n, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const balls = [];
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`timeout: got ${balls.length}/${n} balls`));
    }, timeoutMs);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type !== 'ball') return;
      balls.push(msg);
      if (balls.length >= n) {
        clearTimeout(timer);
        ws.close();
        resolve(balls);
      }
    });
    ws.on('error', reject);
  });
}

const isContiguous = (balls) => balls.every((b, i) => i === 0 || b.seq === balls[i - 1].seq + 1);

describe('health', () => {
  it('GET /api/health -> {status: ok}', async () => {
    const r = await api('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { status: 'ok' });
  });
});

describe('auth and roles', () => {
  it('signs up, rejects duplicates, logs in, rejects bad passwords', async () => {
    const email = `fan_${uid()}@test.dev`;
    const s = await api('POST', '/api/auth/signup', { body: { email, password: 'Sup3rSecret!', name: 'Tester' } });
    assert.equal(s.status, 201);
    assert.ok(s.body.token);
    assert.equal(s.body.user.email, email);
    assert.equal(s.body.user.role, 'fan');
    assert.equal(s.body.user.password_hash, undefined);

    const dup = await api('POST', '/api/auth/signup', { body: { email, password: 'Sup3rSecret!', name: 'Tester' } });
    assert.equal(dup.status, 409);

    const l = await api('POST', '/api/auth/login', { body: { email, password: 'Sup3rSecret!' } });
    assert.equal(l.status, 200);
    assert.ok(l.body.token);
    assert.equal(l.body.user.email, email);

    const bad = await api('POST', '/api/auth/login', { body: { email, password: 'wrong-password' } });
    assert.equal(bad.status, 401);
  });

  it('cannot self-assign admin at signup', async () => {
    const r = await api('POST', '/api/auth/signup', { body: { email: `x_${uid()}@test.dev`, password: 'Sup3rSecret!', name: 'Sneaky', role: 'admin' } });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.role, 'fan');
  });

  it('rejects forged tokens', async () => {
    const r = await api('POST', '/api/matches/demo/chat', { body: { text: 'hi' }, token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIiwicm9sZSI6ImFkbWluIn0.forged' });
    assert.equal(r.status, 401);
  });

  it('simulate is admin only', async () => {
    const fan = await newFan();
    assert.equal((await api('POST', '/api/matches/demo/simulate', { body: {} })).status, 401);
    assert.equal((await api('POST', '/api/matches/demo/simulate', { body: {}, token: fan.token })).status, 403);
    if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      const a = await api('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } });
      assert.equal(a.status, 200);
      assert.equal(a.body.user.role, 'admin');
      const r = await api('POST', '/api/matches/demo/simulate', { body: { action: 'bowl' }, token: a.body.token });
      assert.ok([200, 202].includes(r.status), JSON.stringify(r.body));
    }
  });
});

describe('matches and ball log', () => {
  it('lists the demo match', async () => {
    const r = await api('GET', '/api/matches');
    assert.equal(r.status, 200);
    assert.ok(r.body.matches.some((m) => m.id === 'demo'));
  });

  it('returns every ball after since, in order, with a correct score', async () => {
    const m = await api('GET', '/api/matches/demo');
    const latest = m.body.latestSeq;
    const since = Math.max(0, latest - 10);
    const r = await api('GET', `/api/matches/demo/balls?since=${since}`);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.balls));
    assert.ok(r.body.balls.length >= latest - since);
    assert.equal(r.body.balls[0].seq, since + 1);
    assert.ok(isContiguous(r.body.balls));
    for (const b of r.body.balls) {
      assert.equal(b.type, 'ball');
      assert.ok(Number.isInteger(b.seq));
      assert.match(b.score.overs, /^\d+\.[0-5]$/);
    }
  });

  it('the scorecard is exactly what the raw ball log adds up to', async () => {
    const { body: snap } = await api('GET', '/api/matches/demo');
    if (!snap.balls.length) return; // between games
    const log = await api('GET', `/api/matches/demo/balls?since=${snap.balls[0].seq - 1}`);
    const balls = log.body.balls.filter((b) => b.seq <= snap.latestSeq);
    const audit = auditGame(gameSetup(snap.state.game, snap.state.maxOvers), balls, snap.state);
    assert.deepEqual(audit.problems, []);
    assert.equal(audit.balls, snap.balls.length);
  });

  it('404s an unknown match', async () => {
    assert.equal((await api('GET', '/api/matches/nope/balls?since=0')).status, 404);
  });
});

describe('realtime', () => {
  it('streams live balls with increasing seq', async () => {
    const balls = await collectBalls(`${WS_BASE}/ws?matchId=demo`, 2, 10000);
    assert.ok(balls[1].seq > balls[0].seq);
  });

  it('replays missed balls in order before live ones', async () => {
    const first = await collectBalls(`${WS_BASE}/ws?matchId=demo`, 1, 6000);
    const lastSeen = first[0].seq;
    await new Promise((r) => setTimeout(r, 6000)); // "lose network" for ~2 balls
    const after = await collectBalls(`${WS_BASE}/ws?matchId=demo&since=${lastSeen}`, 4, 12000);
    assert.equal(after[0].seq, lastSeen + 1, 'replay starts right after the last seen seq');
    assert.ok(isContiguous(after), `no gaps or duplicates: ${after.map((b) => b.seq)}`);
  });
});

describe('realtime edge cases', () => {
  it('since=0 replays the whole log, in order, then goes live', async () => {
    const latest = (await api('GET', '/api/matches/demo')).body.latestSeq;
    const { balls } = (await api('GET', '/api/matches/demo/balls?since=0')).body;
    assert.ok(balls[balls.length - 1].seq >= latest, 'reaches the newest ball: no silent page cap');
    assert.ok(isContiguous(balls));
    const viaWs = await collectBalls(`${WS_BASE}/ws?matchId=demo&since=0`, balls.length + 1, 40000);
    assert.equal(viaWs[0].seq, balls[0].seq);
    assert.ok(isContiguous(viaWs));
  });

  it('a client whose since is ahead of the server still gets live balls', async () => {
    const balls = await collectBalls(`${WS_BASE}/ws?matchId=demo&since=999999999`, 1, 10000);
    assert.equal(balls.length, 1);
  });

  it('survives a malformed upgrade request', async () => {
    const u = new URL(BASE);
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    await new Promise((resolve) => {
      const s = u.protocol === 'https:' ? tls.connect(port, u.hostname, { servername: u.hostname }) : net.connect(port, u.hostname);
      s.write(`GET // HTTP/1.1\r\nHost: ${u.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      s.on('error', () => {});
      s.on('close', resolve);
      setTimeout(() => s.destroy(), 1500);
    });
    assert.equal((await api('GET', '/api/health')).status, 200);
  });
});

describe('predictions', () => {
  let fan;
  let window;
  let maxOvers;
  before(async () => {
    fan = await newFan();
    const snap = (await api('GET', '/api/matches/demo')).body;
    window = snap.predictionWindow;
    maxOvers = snap.state.maxOvers;
  });

  it('accepts one prediction per over and rejects a duplicate', async () => {
    // One over ahead, so it can't lock mid-test. When the last over is the open one, use that.
    const body = { innings: window.innings, over: Math.min(window.over + 1, maxOvers - 1), bucket: '6-10' };
    const r = await api('POST', '/api/matches/demo/predictions', { body, token: fan.token });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const dup = await api('POST', '/api/matches/demo/predictions', { body: { ...body, bucket: '11+' }, token: fan.token });
    assert.equal(dup.status, 409);
  });

  it('accepts exactly one of 15 simultaneous predictions', async () => {
    const body = { innings: 2, over: 9, bucket: '0-5' };
    const other = await newFan();
    const results = await Promise.all(Array.from({ length: 15 }, () => api('POST', '/api/matches/demo/predictions', { body, token: other.token })));
    // If innings 2 is already in its last over, all 15 are correctly locked out.
    assert.ok(results.filter((r) => r.status === 201).length <= 1);
    assert.ok(results.every((r) => r.status === 201 || r.status === 409));
  });

  it('locks an over once it has started', async () => {
    const m = await api('GET', '/api/matches/demo');
    const last = m.body.balls[m.body.balls.length - 1];
    const r = await api('POST', '/api/matches/demo/predictions', { body: { innings: last.innings, over: last.over, bucket: '0-5' }, token: fan.token });
    assert.equal(r.status, 409);
  });

  it('validates input and requires auth', async () => {
    const bad = await api('POST', '/api/matches/demo/predictions', { body: { innings: 1, over: 1, bucket: '7-9' }, token: fan.token });
    assert.equal(bad.status, 400);
    const anon = await api('POST', '/api/matches/demo/predictions', { body: { innings: 1, over: 1, bucket: '0-5' } });
    assert.equal(anon.status, 401);
  });

  it('serves a leaderboard', async () => {
    const r = await api('GET', '/api/matches/demo/leaderboard');
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.entries));
  });
});

describe('fan chat', () => {
  it('posts, blocks abuse with 422 and rate limits at 5 per 10 s', async () => {
    const fan = await newFan();
    const ok = await api('POST', '/api/matches/demo/chat', { body: { text: 'What a shot that was!' }, token: fan.token });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.message.text, 'What a shot that was!');

    const abuse = await api('POST', '/api/matches/demo/chat', { body: { text: 'you are a f*cking idiot' }, token: fan.token });
    assert.equal(abuse.status, 422);

    const fan2 = await newFan();
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await api('POST', '/api/matches/demo/chat', { body: { text: `Come on boys ${i}` }, token: fan2.token })).status);
    }
    assert.deepEqual(statuses.slice(0, 5), [201, 201, 201, 201, 201]);
    assert.equal(statuses[5], 429);
  });

  it('does not block ordinary cricket talk', async () => {
    const fan = await newFan();
    for (const text of ['We are batting better now', 'Great partnership between them', 'I bet he hits a six']) {
      assert.equal((await api('POST', '/api/matches/demo/chat', { body: { text }, token: fan.token })).status, 201, text);
    }
  });

  it('requires auth', async () => {
    assert.equal((await api('POST', '/api/matches/demo/chat', { body: { text: 'hi' } })).status, 401);
  });
});

describe('ask the match', () => {
  it('answers from match data', async () => {
    const r = await api('POST', '/api/matches/demo/ask', { body: { question: 'Who is the top scorer?' } });
    assert.equal(r.status, 200);
    assert.equal(typeof r.body.answer, 'string');
    assert.ok(r.body.answer.length > 5);
  });

  it('answers about one player with that player\'s own numbers', async () => {
    const { state } = (await api('GET', '/api/matches/demo')).body;
    const name = state.innings[0].batters[0].name;
    const r = await api('POST', '/api/matches/demo/ask', { body: { question: `How many runs has ${name} scored?` } });
    assert.ok(r.body.answer.includes(name.split(' ')[1]), r.body.answer);
  });

  it('refuses to talk about someone who is not playing', async () => {
    const r = await api('POST', '/api/matches/demo/ask', { body: { question: 'How many runs did Virat Kohli score?' } });
    assert.equal(r.body.source, 'refusal');
    assert.doesNotMatch(r.body.answer, /\d/);
  });

  it('refuses what the data cannot answer', async () => {
    const r = await api('POST', '/api/matches/demo/ask', { body: { question: 'What is the career batting average of the opener?' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.source, 'refusal');
  });
});
