// AI commentary for every ball, off the critical path.
// The ball is already stored and broadcast (with a template line) before this
// runs, so nothing here can delay the live feed.
//
// One request covers every ball bowled since the last one. Providers limit
// requests, not balls: at a ball every 2.5 s, one call per ball would need 24
// requests a minute. If the model is slow or rate limited, balls simply wait
// and go in the next batch; only very old ones are dropped, and those keep
// their template line.
import { config } from '../config.js';
import { complete, llmEnabled, parseJson, paused } from './llm.js';
import { ungroundedNumbers } from './guard.js';
import { log } from '../log.js';

export const commentaryStats = { requested: 0, generated: 0, requests: 0, dropped: 0, rejected: 0, skippedNoViewers: 0 };

/** The only data the model sees: the delivery itself. */
export function ballFacts(ball) {
  let outcome;
  if (ball.wicket) outcome = `WICKET (${ball.wicket.kind})`;
  else if (ball.extra?.type === 'wd') outcome = 'wide';
  else if (ball.extra?.type === 'nb') outcome = 'no-ball';
  else if (ball.extra?.type === 'lb') outcome = 'leg byes';
  else if (ball.extra?.type === 'b') outcome = 'byes';
  else outcome = { 0: 'dot ball', 1: 'single', 2: 'two runs', 3: 'three runs', 4: 'FOUR', 6: 'SIX' }[ball.runs] ?? `${ball.runs} runs`;
  return {
    over: `${ball.over}.${ball.ball}`,
    bowler: ball.bowler,
    batter: ball.batter,
    outcome,
    runsOffBat: ball.runs,
    extraRuns: ball.extra?.runs ?? 0,
    playerOut: ball.wicket?.playerOut ?? null,
    fielder: ball.wicket?.fielder ?? null,
    freeHit: ball.freeHit,
    scoreAfter: `${ball.score.runs}/${ball.score.wickets}`,
    oversAfter: ball.score.overs,
    ...(ball.score.target ? { target: ball.score.target, need: ball.score.need, ballsLeft: ball.score.ballsLeft } : {}),
  };
}

const SYSTEM = `You are a lively Indian TV cricket commentator.
DATA is a list of deliveries. For EACH one write exactly ONE line (max 20 words) about that delivery only.
Use only that delivery's data: no shot names, field positions, speeds, history or numbers that are not in it.
You may add emotion, crowd atmosphere and the odd Hinglish exclamation (e.g. "Kya shot!"). Vary the wording.
Reply with JSON only: {"lines": [{"id": <the delivery's id>, "text": "..."}]}`;

const names = (facts) => [facts.bowler, facts.batter, facts.playerOut, facts.fielder].filter(Boolean);
const surname = (name) => name.split(' ').at(-1);

// Claims one delivery can't support. Models reach for these out of habit.
const NOT_IN_A_BALL =
  /\b(?:india|pakistan|australia|england|new zealand|south africa|sri lanka|bangladesh|afghanistan|west indies|ipl|world cup|maiden|hat-?trick|half-?century|century|fifty|hundred|debut)\b/i;

/**
 * A line is used only if every number in it is in its own ball's data, and it
 * names nobody from the other balls in the batch (`others`), and it claims no
 * milestone or national team that a single delivery says nothing about.
 */
export function validateLine(text, facts, others = []) {
  if (typeof text !== 'string') return null;
  const line = text.split('\n')[0].replace(/^["'\s]+|["'\s]+$/g, '').trim();
  if (line.length < 8 || line.length > 180) return null;
  if (ungroundedNumbers(line, facts).length) return null;
  if (NOT_IN_A_BALL.test(line)) return null;
  const mine = names(facts).map(surname);
  const strangers = others.flatMap(names).map(surname).filter((n) => !mine.includes(n));
  if (strangers.some((n) => new RegExp(`\\b${n}\\b`, 'i').test(line))) return null;
  return line;
}

export function createCommentator({ onCommentary, viewerCount, gapMs = config.llm.commentaryGapMs }) {
  const waiting = [];
  let busy = false;
  let timer = null;
  let lastRequest = 0;

  async function writeBatch(balls) {
    const facts = balls.map(ballFacts);
    commentaryStats.requests += 1;
    const reply = await complete({
      purpose: 'commentary',
      model: config.llm.fastModel,
      system: SYSTEM,
      user: `DATA: ${JSON.stringify(facts.map((f, i) => ({ id: i + 1, ...f })))}`,
      maxTokens: 40 + balls.length * 60,
      json: true,
      timeoutMs: config.llm.commentaryTimeoutMs,
    });
    const lines = parseJson(reply)?.lines;
    if (!Array.isArray(lines)) return;
    for (const [i, ball] of balls.entries()) {
      const line = validateLine(lines.find((l) => Number(l?.id) === i + 1)?.text, facts[i], facts);
      if (!line) {
        commentaryStats.rejected += 1;
        continue;
      }
      commentaryStats.generated += 1;
      await onCommentary(ball, line);
    }
  }

  async function flush() {
    timer = null;
    // Paused = rate limited: keep the balls and look again shortly.
    if (paused(config.llm.fastModel)) return schedule(2000);
    busy = true;
    lastRequest = Date.now();
    await writeBatch(waiting.splice(0)).catch((err) => log.warn('commentary failed', { err: err.message }));
    busy = false;
    schedule();
  }

  function schedule(delay = Math.max(0, lastRequest + gapMs - Date.now())) {
    if (busy || timer || !waiting.length) return;
    timer = setTimeout(flush, delay);
  }

  return {
    enqueue(ball) {
      if (!llmEnabled() || !config.llm.commentaryEnabled) return;
      // Nobody watching anywhere: don't spend tokens on an empty stadium.
      if (viewerCount() === 0) {
        commentaryStats.skippedNoViewers += 1;
        return;
      }
      commentaryStats.requested += 1;
      waiting.push(ball);
      while (waiting.length > config.llm.commentaryMaxWaiting) {
        waiting.shift();
        commentaryStats.dropped += 1;
      }
      schedule();
    },
  };
}
