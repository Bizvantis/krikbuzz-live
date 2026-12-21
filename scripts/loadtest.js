#!/usr/bin/env node
// Realtime load test: N WebSocket clients on one match for D seconds.
//   node scripts/loadtest.js --url http://localhost:8080 --clients 50 --seconds 30 --churn 0.2
//
// Measures, per ball:
//   latency = client receive time - ball.ts (server clock; exact on one machine,
//             includes clock skew against a remote server)
//   spread  = last client receive - first client receive (skew-free: how far
//             apart fans see the same ball)
// and checks every client got every ball exactly once, in order, including the
// `churn` fraction of clients that disconnect mid-test and reconnect with
// ?since=<last seq>.
import WebSocket from 'ws';
import fs from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const BASE = (args.url || process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const CLIENTS = Number(args.clients || 50);
const SECONDS = Number(args.seconds || 30);
const CHURN = Number(args.churn ?? 0.2);
const MATCH = args.match || 'demo';
// Reconnects ask for channels=all to get the server's `replay_done` marker,
// which separates replayed (late by design) balls from live ones.
const wsUrl = (since) => `${BASE.replace(/^http/, 'ws')}/ws?matchId=${MATCH}${since !== undefined ? `&since=${since}&channels=all` : ''}`;

const received = new Map(); // seq -> { ts, times: [] }
const clients = [];
const errors = [];

function startClient(id) {
  const c = { id, seqs: [], dupes: 0, outOfOrder: 0, reconnects: 0, instances: new Set(), ws: null, done: false };
  const connect = (since) => {
    const ws = new WebSocket(wsUrl(since));
    c.ws = ws;
    c.replaying = since !== undefined;
    ws.on('message', (raw) => {
      const now = Date.now();
      const msg = JSON.parse(raw);
      if (msg.type === 'replay_done') c.replaying = false;
      if (msg.type !== 'ball') return;
      const last = c.seqs[c.seqs.length - 1];
      if (last !== undefined && msg.seq <= last) c.dupes += 1;
      else if (last !== undefined && msg.seq !== last + 1) c.outOfOrder += 1;
      c.seqs.push(msg.seq);
      let r = received.get(msg.seq);
      if (!r) received.set(msg.seq, (r = { ts: msg.ts, times: [], replayed: 0 }));
      // Replayed balls are old by design; only live deliveries count for latency.
      if (c.replaying) r.replayed += 1;
      else r.times.push(now);
    });
    ws.on('error', (e) => errors.push(`${id}: ${e.message}`));
    ws.on('close', () => {
      if (c.done) return;
      // Planned drop (churn) waits offlineMs; an unplanned one (server died)
      // reconnects like the browser does, with ?since=<last seq>.
      const wait = c.reconnectPending ? c.offlineMs : 500 + Math.random() * 1000;
      c.reconnectPending = false;
      c.reconnects += 1;
      setTimeout(() => connect(c.seqs[c.seqs.length - 1]), wait);
    });
  };
  connect();
  // Churners drop their connection at a random time and come back 3-6 s later.
  if (Math.random() < CHURN) {
    setTimeout(() => {
      c.reconnectPending = true;
      c.offlineMs = 3000 + Math.random() * 3000;
      c.ws.terminate();
    }, 3000 + Math.random() * (SECONDS * 1000 - 12000));
  }
  return c;
}

const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

async function main() {
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
  if (health.status !== 'ok') throw new Error('server not healthy');
  console.log(`Connecting ${CLIENTS} clients to ${BASE} for ${SECONDS}s (churn ${CHURN * 100}%)...`);
  for (let i = 0; i < CLIENTS; i++) clients.push(startClient(i));
  await new Promise((r) => setTimeout(r, SECONDS * 1000));
  for (const c of clients) {
    c.done = true;
    c.ws.close();
  }

  // Only judge balls bowled after everyone connected and before shutdown.
  const firstCommon = Math.max(...clients.map((c) => c.seqs[0] ?? Infinity));
  const lastCommon = Math.min(...clients.map((c) => c.seqs[c.seqs.length - 1] ?? -Infinity));
  const expected = [];
  for (let s = firstCommon; s <= lastCommon; s++) expected.push(s);

  let missing = 0;
  for (const c of clients) {
    const have = new Set(c.seqs);
    for (const s of expected) if (!have.has(s)) missing += 1;
  }

  const latencies = [];
  const spreads = [];
  for (const s of expected) {
    const r = received.get(s);
    if (!r || !r.times.length) continue;
    for (const t of r.times) latencies.push(t - r.ts);
    spreads.push(Math.max(...r.times) - Math.min(...r.times));
  }
  const within1s = latencies.filter((l) => l <= 1000).length;
  const report = {
    url: BASE,
    clients: CLIENTS,
    seconds: SECONDS,
    ballsChecked: expected.length,
    deliveriesExpected: expected.length * CLIENTS,
    missingDeliveries: missing,
    duplicates: clients.reduce((s, c) => s + c.dupes, 0),
    outOfOrder: clients.reduce((s, c) => s + c.outOfOrder, 0),
    reconnects: clients.reduce((s, c) => s + c.reconnects, 0),
    latencyMs: { p50: pct(latencies, 50), p95: pct(latencies, 95), p99: pct(latencies, 99), max: pct(latencies, 100) },
    spreadAcrossClientsMs: { p50: pct(spreads, 50), max: pct(spreads, 100) },
    liveDeliveriesWithin1s: `${within1s}/${latencies.length} (${latencies.length ? ((within1s / latencies.length) * 100).toFixed(2) : 0}%)`,
    errors: errors.slice(0, 5),
  };
  console.log(JSON.stringify(report, null, 2));
  fs.writeFileSync('loadtest-report.json', JSON.stringify(report, null, 2));
  const pass = expected.length > 0 && missing === 0 && report.duplicates === 0 && report.outOfOrder === 0 && within1s === latencies.length;
  console.log(pass ? 'PASS: every client got every ball, in order, within 1 s' : 'FAIL: see report above');
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
