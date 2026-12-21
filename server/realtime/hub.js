// WebSocket hub: /ws?matchId=<id>&since=<seq>[&channels=all]
//
// Reconnect contract: a client sends the last seq it has. We
//   1. register it as "catching up" (live balls are buffered, not sent),
//   2. send every ball with seq > since, in order (ring buffer, else Postgres),
//   3. flush the buffer, skipping anything already sent (dedupe by seq),
//   4. switch it to live.
// Because registration happens before the history read, a ball can't fall in
// between the two: it is either in the history, the buffer, or both (deduped).
//
// Only `type: "ball"` messages are sent by default. Browsers opt in to chat,
// commentary, leaderboard and presence with channels=all.
import { WebSocketServer } from 'ws';
import { log } from '../log.js';

export function createHub({ server, projections, config, stats }) {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
  const rooms = new Map(); // matchId -> Set<client>

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return socket.destroy();
    const matchId = url.searchParams.get('matchId') || 'demo';
    const projection = projections.get(matchId);
    if (!projection) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url, projection));
  });

  function onConnection(ws, url, projection) {
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw !== null && /^\d+$/.test(sinceRaw) ? Number(sinceRaw) : null;
    const client = {
      ws,
      matchId: projection.matchId,
      lastSeq: since ?? projection.lastSeq,
      live: false,
      buffer: [],
      extras: url.searchParams.get('channels') === 'all',
      alive: true,
    };
    let room = rooms.get(client.matchId);
    if (!room) rooms.set(client.matchId, (room = new Set()));
    room.add(client);
    stats.wsConnections += 1;

    ws.on('pong', () => (client.alive = true));
    ws.on('close', () => room.delete(client));
    ws.on('error', () => room.delete(client));
    ws.on('message', (raw) => {
      // Clients may send {"type":"ping"}; we keep it cheap and answer inline.
      if (raw.length < 64 && String(raw).includes('ping')) safeSend(client, '{"type":"pong"}');
    });

    if (since === null) {
      client.live = true;
      if (client.extras) sendHello(client, projection);
      return;
    }
    catchUp(client, projection, since).catch((err) => {
      log.warn('replay failed', { err: err.message });
      ws.close(1011, 'replay failed');
    });
  }

  async function catchUp(client, projection, since) {
    const from = since;
    let replayed = 0;
    const mem = projection.fromRing(since);
    if (mem) {
      // Synchronous path: nothing can interleave with this loop.
      for (const e of mem) {
        safeSend(client, e.wire);
        client.lastSeq = e.seq;
        replayed += 1;
      }
    } else {
      // Cold path: page through Postgres while live balls are buffered.
      let cursor = since;
      for (;;) {
        const balls = await projection.ballsSince(cursor, 1000);
        if (!balls.length) break;
        for (const b of balls) {
          safeSend(client, JSON.stringify(b));
          client.lastSeq = b.seq;
          replayed += 1;
        }
        cursor = balls[balls.length - 1].seq;
        if (balls.length < 1000) break;
      }
    }
    for (const msg of client.buffer) deliver(client, msg);
    client.buffer = [];
    client.live = true;
    stats.replayedBalls += replayed;
    if (client.extras) {
      safeSend(client, JSON.stringify({ type: 'replay_done', from, to: client.lastSeq, count: replayed }));
      sendHello(client, projection);
    }
  }

  function sendHello(client, projection) {
    safeSend(client, JSON.stringify({ type: 'hello', matchId: projection.matchId, latestSeq: projection.lastSeq, instance: config.instanceId }));
  }

  function safeSend(client, wire) {
    const { ws } = client;
    if (ws.readyState !== ws.OPEN) return;
    // A fan whose socket can't keep up is cut loose; their client reconnects
    // with its last seq and replays, instead of us buffering unbounded memory.
    if (ws.bufferedAmount > config.ws.maxBufferedBytes) {
      stats.slowConsumersDropped += 1;
      ws.terminate();
      return;
    }
    ws.send(wire);
  }

  function deliver(client, msg) {
    if (msg.seq !== undefined) {
      if (msg.seq <= client.lastSeq) return; // already sent during replay
      client.lastSeq = msg.seq;
    }
    safeSend(client, msg.wire);
  }

  /** Fan a pre-serialised message out to a match room. Serialised once, sent N times. */
  function broadcast(matchId, msg, { extrasOnly = false } = {}) {
    const room = rooms.get(matchId);
    if (!room) return;
    for (const client of room) {
      if (extrasOnly && !client.extras) continue;
      if (!client.live) client.buffer.push(msg);
      else deliver(client, msg);
    }
  }

  for (const projection of projections.values()) {
    projection.on('ball', (e) => {
      stats.ballsBroadcast += 1;
      broadcast(projection.matchId, { seq: e.seq, wire: e.wire });
    });
  }

  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const client of room) {
        if (!client.alive) {
          client.ws.terminate();
          room.delete(client);
          continue;
        }
        client.alive = false;
        client.ws.ping();
      }
    }
  }, config.ws.heartbeatMs);
  heartbeat.unref();

  return {
    broadcastExtra(matchId, payload) {
      broadcast(matchId, { wire: JSON.stringify(payload) }, { extrasOnly: true });
    },
    connectionCount() {
      let n = 0;
      for (const room of rooms.values()) n += room.size;
      return n;
    },
    close() {
      clearInterval(heartbeat);
      for (const room of rooms.values()) for (const c of room) c.ws.close(1001, 'server shutting down');
      wss.close();
    },
  };
}
