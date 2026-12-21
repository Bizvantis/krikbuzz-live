// AI commentary, one line per ball, off the critical path.
// The ball is already stored and broadcast (with a template line) before this
// runs. A small bounded queue feeds at most 2 concurrent LLM calls; if the LLM
// falls behind, the oldest jobs are dropped and those balls keep their
// template line. Nothing here can delay the live feed.
import { config } from '../config.js';
import { complete, llmEnabled } from './llm.js';
import { ungroundedNumbers } from './guard.js';

export const commentaryStats = { requested: 0, generated: 0, dropped: 0, rejected: 0, skippedNoViewers: 0, stale: 0 };

const MAX_QUEUE = 3;
const MAX_CONCURRENCY = 2;
const STALE_MS = 10_000;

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
Write exactly ONE line (max 20 words) about the delivery in DATA.
Use only DATA: no shot names, field positions, speeds, history or numbers that are not in DATA.
You may add emotion, crowd atmosphere and the odd Hinglish exclamation (e.g. "Kya shot!").
Output the line only, no quotes.`;

export function validateLine(text, facts) {
  if (!text) return null;
  const line = text.split('\n')[0].replace(/^["'\s]+|["'\s]+$/g, '').trim();
  if (line.length < 8 || line.length > 180) return null;
  if (ungroundedNumbers(line, facts).length) return null;
  return line;
}

export function createCommentator({ onCommentary, viewerCount }) {
  const queue = [];
  let running = 0;

  async function generate(ball) {
    if (Date.now() - ball.ts > STALE_MS) {
      commentaryStats.stale += 1;
      return;
    }
    const facts = ballFacts(ball);
    const text = await complete({
      purpose: 'commentary',
      model: config.llm.fastModel,
      system: SYSTEM,
      user: `DATA: ${JSON.stringify(facts)}`,
      maxTokens: 60,
      timeoutMs: 3500,
    });
    const line = validateLine(text, facts);
    if (!line) {
      if (text) commentaryStats.rejected += 1;
      return;
    }
    commentaryStats.generated += 1;
    await onCommentary(ball, line);
  }

  function pump() {
    while (running < MAX_CONCURRENCY && queue.length) {
      const ball = queue.shift();
      running += 1;
      generate(ball)
        .catch(() => {})
        .finally(() => {
          running -= 1;
          pump();
        });
    }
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
      queue.push(ball);
      while (queue.length > MAX_QUEUE) {
        queue.shift();
        commentaryStats.dropped += 1;
      }
      pump();
    },
  };
}
