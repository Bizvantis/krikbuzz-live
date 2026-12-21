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
      return { ...s, chat: a.messages };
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

    async function start() {
      let since = 0;
      try {
        const snap = await api(`/api/matches/${matchId}`);
        if (cancelled) return;
        dispatch({ type: 'snapshot', snap });
        since = snap.latestSeq;
        try {
          localStorage.setItem(SNAPSHOT_KEY(matchId), JSON.stringify({ ...snap, balls: snap.balls.slice(-60) }));
        } catch {}
      } catch (err) {
        const cached = localStorage.getItem(SNAPSHOT_KEY(matchId));
        if (cached) {
          const snap = JSON.parse(cached);
          dispatch({ type: 'snapshot', snap, fromCache: true });
          since = snap.latestSeq;
        } else {
          dispatch({ type: 'error', error: err.message });
        }
      }
      if (cancelled) return;

      conn = new LiveConnection({
        matchId,
        since,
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
              return dispatch({ type: 'replay', count: m.count, from: m.from, to: m.to });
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

  return { store, dispatch, conn: connRef };
}
