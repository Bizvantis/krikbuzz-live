// Deterministic commentary used instantly with every ball, and as the fallback
// whenever the LLM is slow, rate limited or unavailable. The live feed never
// waits for AI: AI text replaces this line later, if it arrives.

const surname = (name) => name.split(' ').slice(-1)[0];

const LINES = {
  0: ['{bowler} to {batter}, no run. Tight line.', 'Dot ball. {batter} defends solidly.', '{bowler} beats {batter} outside off. No run.'],
  1: ['{batter} works it away for a single.', 'Pushed into the gap, they jog through for one.', 'Tapped to cover, quick single taken.'],
  2: ['{batter} places it in the gap and they come back for two.', 'Good running, two more to the total.'],
  3: ['{batter} finds the deep, and they hustle three.'],
  4: ['FOUR! {batter} threads it through the off side.', 'FOUR! Cracking shot from {batter}, races to the rope.', 'FOUR! {bowler} drifts onto the pads and {batter} helps it away.'],
  6: ['SIX! {batter} launches {bowler} into the stands.', 'SIX! Huge hit from {batter}, that is out of here.', 'SIX! {batter} clears the long boundary with ease.'],
};

const WICKET = {
  caught: 'OUT! {batter} holes out, taken by {fielder}. {bowler} strikes.',
  bowled: 'OUT! Bowled him! {bowler} knocks back the stumps of {batter}.',
  lbw: 'OUT! Plumb in front. {batter} is lbw to {bowler}.',
  stumped: 'OUT! Stumped! {fielder} is quick behind the stumps, {batter} has to go.',
  'run out': 'OUT! Run out! A direct hit from {fielder} catches {batter} short.',
};

function fill(text, ball) {
  return text
    .replaceAll('{batter}', surname(ball.wicket?.playerOut ?? ball.batter))
    .replaceAll('{bowler}', surname(ball.bowler))
    .replaceAll('{fielder}', ball.wicket?.fielder ? surname(ball.wicket.fielder) : 'the fielder');
}

export function templateCommentary(ball) {
  const pickFrom = (arr) => arr[ball.seq % arr.length];
  let line;
  if (ball.wicket) {
    line = fill(WICKET[ball.wicket.kind] ?? 'OUT! {batter} has to walk back.', ball);
    if (ball.wicket.kind === 'caught' && ball.wicket.fielder === ball.bowler) {
      line = fill('OUT! Caught and bowled! {bowler} takes a sharp return catch.', ball);
    }
  } else if (ball.extra?.type === 'wd') {
    line = fill(`Wide from {bowler}${ball.extra.runs > 1 ? `, and it runs away for ${ball.extra.runs - 1} more` : ''}.`, ball);
  } else if (ball.extra?.type === 'nb') {
    line = fill(`No-ball! Free hit coming up.${ball.runs ? ` {batter} adds ${ball.runs} off the bat.` : ''}`, ball);
  } else if (ball.extra?.type === 'lb' || ball.extra?.type === 'b') {
    line = fill(`${ball.extra.runs} ${ball.extra.type === 'lb' ? 'leg bye' : 'bye'}${ball.extra.runs > 1 ? 's' : ''}, ${ball.extra.type === 'lb' ? 'off the pad and away' : 'past the bat and past the keeper'}.`, ball);
  } else {
    line = fill(pickFrom(LINES[ball.runs] ?? ['{batter} scores {runs}.']), ball).replace('{runs}', String(ball.runs));
  }
  if (ball.freeHit) line = `Free hit. ${line}`;
  return line;
}
