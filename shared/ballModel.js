// How likely is each outcome of the next delivery? One model, two users:
//   - the simulator draws the real ball from it (server/sim/outcomes.js);
//   - the win-probability worm plays out the rest of the game with it (winprob.js).
// Pure functions with no Node or browser APIs, so it runs in both places.

// Base weights per 1000 deliveries, tuned so 10-over innings land near real T10
// numbers (about 95 runs for 4 to 5 wickets; checked by a unit test).
const BASE = { 0: 300, 1: 335, 2: 75, 3: 6, 4: 118, 6: 62, W: 78, wd: 32, nb: 7, lb: 15, b: 4 };

export function pick(entries, rng) {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [key, w] of entries) {
    r -= w;
    if (r < 0) return key;
  }
  return entries[entries.length - 1][0];
}

/** Mulberry32: a small seeded generator. Same seed, same sequence, on any device. */
export function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param progress      0..1, how far through the innings we are
 * @param skill         0..1, batting skill of the striker
 * @param requiredRate  runs per over needed to win, or null when batting first
 */
export function outcomeWeights({ progress, skill, requiredRate = null }) {
  const w = { ...BASE };
  if (progress < 0.3) {
    w[4] *= 1.3; // powerplay: the field is up
  } else if (progress > 0.75) {
    w[6] *= 1.7; // death overs: swing hard
    w[4] *= 1.2;
    w.W *= 1.4;
    w[0] *= 0.85;
  }
  // Weaker batters get out more and clear the rope less.
  w.W *= 1.6 - skill;
  w[6] *= 0.5 + skill;
  w[4] *= 0.6 + skill * 0.6;
  // A steep chase forces risks; a gentle one lets batters play safe.
  if (requiredRate !== null) {
    if (requiredRate > 10) {
      w[6] *= 1.4;
      w[4] *= 1.15;
      w.W *= 1.3;
    } else if (requiredRate < 7) {
      w[6] *= 0.75;
      w.W *= 0.8;
    }
  }
  return w;
}
