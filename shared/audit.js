// "Don't trust us, check": re-score a game from its raw ball log and compare
// the result with what the server claims. The browser runs this for the fan
// (More -> Verify every ball); the contract tests run it against a live URL.
import { applyBall, createGameState, scoreLine } from './engine.js';

/**
 * @param setup   the game's starting point (gameSetup in teams.js)
 * @param balls   every ball of the game so far, as the API returned them
 * @param claimed the server's own scoreboard state after the last of those balls
 */
export function auditGame(setup, balls, claimed) {
  const problems = [];
  const state = createGameState(setup);
  let previous = null;
  for (const ball of balls) {
    if (previous !== null && ball.seq !== previous + 1) problems.push(`Ball #${ball.seq} came after #${previous}`);
    previous = ball.seq;
    try {
      applyBall(state, ball);
    } catch (err) {
      problems.push(`Ball #${ball.seq} does not fit the game: ${err.message}`);
      break;
    }
    // Every ball carries the score after it, so each one can be checked.
    const mine = scoreLine(state, ball.innings);
    const wrong = Object.keys(mine).find((k) => mine[k] !== ball.score?.[k]);
    if (wrong) problems.push(`Ball #${ball.seq}: ${wrong} should be ${mine[wrong]}, the feed says ${ball.score?.[wrong]}`);
  }
  // Batters, bowlers, extras, overs and fall of wickets, all at once.
  const card = (s) => JSON.stringify([s.innings, s.target, s.status, s.result]);
  if (card(state) !== card(claimed)) problems.push("The server's scorecard differs from the one rebuilt from the balls");
  return { ok: problems.length === 0, balls: balls.length, from: balls[0]?.seq ?? null, to: previous, problems };
}
