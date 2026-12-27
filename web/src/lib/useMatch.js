// Match store: snapshot over REST, then a gap-free ball stream over WebSocket.
// Each ball goes through the SAME scoring engine the server uses
// (shared/engine.js), so the scoreboard the fan sees is computed, not trusted.
import { useEffect, useReducer, useRef } from 'react';
import { applyBall, createGameState } from '@shared/engine.js';
import { gameSetup } from '@shared/teams.js';
import { api } from './api.js';
import { LiveConnection } from './live.js';

const MAX_BALLS = 400;
const SNAPSHOT_KEY = (id) => `kb.snapshot.${id}`;

const initial = {
  status: 'loading', // loading | ready | error
  error: null,
  conn: 'connecting', // connecting | live | reconnecting | offline
  fromCache: false,
  state: null,
  balls: [],
  lastBall: null,
  latestSeq: 0,
  chat: [],
  leaderboard: null,
  summaries: [],
  watching: null,
  instance: null,
  lastResult: null,
  events: [], // transient UI events (toasts, flashes)
};

/** The scorecard saved on this device: what an offline fan sees. */
function readSaved(id) {
  try {
    const saved = JSON.parse(localStorage.getItem(SNAPSHOT_KEY(id)));
    return saved?.state && saved.latestSeq ? saved : null;
  } catch {
    return null;
  }
}

function save(id, { state, balls, latestSeq, lastResult }) {
  try {
    localStorage.setItem(SNAPSHOT_KEY(id), JSON.stringify({ state, balls: balls.slice(-150), latestSeq, lastResult, savedAt: Date.now() }));
  } catch {
    // Storage full or blocked (private mode): offline just won't have a copy.
  }
}

let eventId = 0;
const withEvent = (s, e) => ({ ...s, events: [...s.events.slice(-4), { id: ++eventId, ...e }] });

function reducer(s, a) {
  switch (a.type) {
    case 'snapshot': {
      const { snap, fromCache } = a;
      return {
        ...s,
        status: 'ready',
        error: null,
        fromCache: !!fromCache,
        state: snap.state,
        balls: snap.balls ?? [],
        lastBall: snap.balls?.[snap.balls.length - 1] ?? null,
        latestSeq: snap.latestSeq,
        lastResult: snap.lastResult ?? null,
      };
    }
    case 'error':
      return { ...s, status: s.state ? s.status : 'error', error: a.error };
    case 'conn':
      return { ...s, conn: a.conn };
    case 'ball': {
      const ball = a.ball;
      let state = s.state;
      let balls = s.balls;
      let lastResult = s.lastResult;
      if (!state || state.game !== ball.game || state.status === 'complete') {
        state = createGameState(gameSetup(ball.game, state?.maxOvers ?? 10));
        balls = [];
      }
      const next = structuredClone(state);
      try {
        applyBall(next, ball);
      } catch {
        return s; // should never happen with a gap-free stream; keep the last good state
      }
      if (ball.result) lastResult = `Game ${ball.game}: ${ball.result}`;
      let out = { ...s, state: next, balls: [...balls, ball].slice(-MAX_BALLS), lastBall: ball, latestSeq: ball.seq, lastResult, fromCache: false };
      if (ball.wicket) out = withEvent(out, { kind: 'wicket', ball });
      else if (ball.runs === 6) out = withEvent(out, { kind: 'six', ball });
      else if (ball.runs === 4 && !ball.extra) out = withEvent(out, { kind: 'four', ball });
      if (ball.result) out = withEvent(out, { kind: 'result', text: ball.result });
      return out;
    }
    case 'commentary':
      return {
        ...s,
        balls: s.balls.map((b) => (b.seq === a.msg.seq ? { ...b, commentary: a.msg.text, commentarySource: a.msg.source } : b)),
      };
    case 'chat':
      if (s.chat.some((m) => m.id === a.message.id)) return s;
      return { ...s, chat: [...s.chat, a.message].slice(-150) };
    case 'chatHistory':
      return { ...s, chat: [...a.messages, ...s.chat.filter((m) => !a.messages.some((h) => h.id === m.id))] };
    case 'leaderboard':
      return { ...s, leaderboard: a.entries };
    case 'summary':
      return withEvent({ ...s, summaries: [a.summary, ...s.summaries].slice(0, 6) }, { kind: 'summary', summary: a.summary });
    case 'summaries':
      return { ...s, summaries: a.summaries };
    case 'presence':
      return { ...s, watching: a.watching };
    case 'hello':
      return { ...s, instance: a.instance };
    case 'replay':
      return a.count > 0 ? withEvent(s, { kind: 'replay', count: a.count, from: a.from, to: a.to }) : s;
    case 'overResult':
      return withEvent(s, { kind: 'over', ...a.msg });
    default:
      return s;
  }
}

export function useMatch(matchId) {
  const [store, dispatch] = useReducer(reducer, initial);
  const connRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let conn = null;

    async function loadSnapshot() {
      const snap = await api(`/api/matches/${matchId}`);
      if (!cancelled) dispatch({ type: 'snapshot', snap });
      return snap.latestSeq;
    }

    async function start() {
      let since;
      let lastSeenAt;
      // Without a scoreboard there is nothing to apply balls to, so keep trying
      // until we have a snapshot: fresh, or the last one saved on this device.
      for (let attempt = 0; since === undefined && !cancelled; attempt++) {
        try {
          since = await loadSnapshot();
        } catch (err) {
          const saved = readSaved(matchId);
          if (saved) {
            dispatch({ type: 'snapshot', snap: saved, fromCache: true });
            since = saved.latestSeq;
            lastSeenAt = saved.savedAt;
          } else {
            dispatch({ type: 'error', error: err.message });
            await new Promise((r) => setTimeout(r, Math.min(10000, 1000 * 2 ** attempt)));
          }
        }
      }
      if (cancelled) return;

      conn = new LiveConnection({
        matchId,
        since,
        lastSeenAt,
        resync: loadSnapshot,
        onBall: (ball) => dispatch({ type: 'ball', ball }),
        onStatus: (c) => dispatch({ type: 'conn', conn: c }),
        onMessage: (m) => {
          switch (m.type) {
            case 'commentary':
              return dispatch({ type: 'commentary', msg: m });
            case 'chat':
              return dispatch({ type: 'chat', message: m });
            case 'leaderboard':
              return dispatch({ type: 'leaderboard', entries: m.entries });
            case 'summary':
              return dispatch({ type: 'summary', summary: m });
            case 'presence':
              return dispatch({ type: 'presence', watching: m.watching });
            case 'hello':
              return dispatch({ type: 'hello', instance: m.instance });
            case 'replay_done':
              // The first connection may also replay a ball or two (bowled while the
              // page loaded). That isn't a comeback, so only later ones get a toast.
              return conn.reconnected ? dispatch({ type: 'replay', count: m.count, from: m.from, to: m.to }) : undefined;
            case 'over_result':
              return dispatch({ type: 'overResult', msg: m });
            default:
              return undefined;
          }
        },
      });
      connRef.current = conn;
      conn.connect();

      // Side data loads in parallel; failures just leave those panels empty.
      api(`/api/matches/${matchId}/chat`).then((d) => !cancelled && dispatch({ type: 'chatHistory', messages: d.messages })).catch(() => {});
      api(`/api/matches/${matchId}/leaderboard`).then((d) => !cancelled && dispatch({ type: 'leaderboard', entries: d.entries })).catch(() => {});
      api(`/api/matches/${matchId}/summaries`)
        .then((d) =>
          !cancelled &&
          dispatch({ type: 'summaries', summaries: d.summaries.map((x) => ({ ...x, highlights: x.highlights })) }),
        )
        .catch(() => {});
    }

    start();
    return () => {
      cancelled = true;
      conn?.close();
    };
  }, [matchId]);

  // Keep the saved scorecard current, ball by ball, so losing signal at any
  // moment still leaves the latest score on the phone.
  useEffect(() => {
    if (store.state && !store.fromCache) save(matchId, store);
  }, [matchId, store.latestSeq, store.fromCache]);

  return { store, dispatch, conn: connRef };
}
