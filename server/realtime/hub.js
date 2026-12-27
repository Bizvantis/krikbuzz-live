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

const REPLAY_PAGE = 500;

/** `since` from the URL: null = live only. Anything unusable must still get live balls. */
export function parseSince(raw, latestSeq) {
  if (raw === null || raw === '' || !/^-?\d+$/.test(raw)) return null;
  const since = Math.max(0, Number(raw));
  // A little ahead of us is normal (another instance was faster). Far ahead means
  // the client remembers a match log that no longer exists: start it from now,
  // or it would wait forever for a seq we won't reach.
  return since > latestSeq + 100 ? latestSeq : since;
}

/** Resolves once most of what we queued on this socket has left the process. */
async function drained(ws, lowWater = 128 * 1024) {
  while (ws.readyState === ws.OPEN && ws.bufferedAmount > lowWater) await new Promise((r) => setTimeout(r, 20));
}

export function createHub({ server, projections, config, stats }) {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
  const rooms = new Map(); // matchId -> Set<client>

  server.on('upgrade', (req, socket, head) => {
    // Until ws takes over, nobody else handles errors on this raw socket.
    socket.on('error', () => socket.destroy());
    let url;
    try {
      url = new URL(req.url, 'http://x');
    } catch {
      // "GET //" is not a valid URL. An uncaught throw here would take the process down.
      return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    }
    if (url.pathname.replace(/\/$/, '') !== '/ws') return socket.destroy();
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
    const since = parseSince(sinceRaw, projection.lastSeq);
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
    // Page through history. Each page comes from the ring buffer, or from
    // Postgres when the ring doesn't reach back that far. Between pages we wait
    // for the socket to drain: a long replay to a phone on 4G must be paced,
    // not mistaken for a slow consumer and cut off.
    while (client.ws.readyState === client.ws.OPEN) {
      const page = projection.fromRing(client.lastSeq, REPLAY_PAGE) ?? (await projection.pageFromDb(client.lastSeq, REPLAY_PAGE));
      for (const e of page) {
        safeSend(client, e.wire);
        client.lastSeq = e.seq;
        replayed += 1;
      }
      if (page.length < REPLAY_PAGE) break;
      await drained(client.ws);
    }
    // No await from here to `live = true`, so no ball can slip in between.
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
