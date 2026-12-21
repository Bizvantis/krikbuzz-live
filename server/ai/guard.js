// The grounding guard: an AI answer may only contain numbers that exist in the
// data we gave it. Anything else is treated as invented and the answer is
// thrown away (the caller then falls back to a rule-based answer or refuses).

const WORD_NUMBERS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100, century: 100,
};

const norm = (n) => String(Number(n));

/** Every number in a piece of text, digits and number words, normalised. */
export function numbersIn(text) {
  const found = [];
  for (const m of String(text).matchAll(/\d+(?:\.\d+)?/g)) found.push(norm(m[0]));
  for (const m of String(text).toLowerCase().matchAll(/\b[a-z]+\b/g)) {
    // "six" and "four" are also cricket shots ("hit a six"); only count them
    // when they are clearly used as a quantity ("six wickets", "four runs").
    const w = m[0];
    if (!(w in WORD_NUMBERS)) continue;
    // "a six over midwicket" is a shot, "six overs" is a quantity: plural units only.
    const quantity = /^\s*(runs|wickets|overs|balls|sixes|fours|boundaries|run|wicket|ball)\b/.test(String(text).slice(m.index + w.length).toLowerCase());
    if ((w === 'six' || w === 'four' || w === 'one') && !quantity) continue;
    found.push(norm(WORD_NUMBERS[w]));
  }
  return found;
}

/** All numbers present anywhere in a facts object. */
export function allowedNumbers(facts) {
  return new Set(numbersIn(JSON.stringify(facts)).filter((n) => n !== 'NaN'));
}

/** Numbers in `text` that are not backed by `facts`. Empty array = grounded. */
export function ungroundedNumbers(text, facts) {
  const allowed = facts instanceof Set ? facts : allowedNumbers(facts);
  return [...new Set(numbersIn(text))].filter((n) => !allowed.has(n));
}
