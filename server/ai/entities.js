// Who is a piece of text about? Finds this match's players and teams in a
// question or an answer. Used twice: the rule-based answerer needs to know whose
// numbers to look up, and the guard needs to know whose numbers were quoted.
const words = (s) => String(s).toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
const has = (tokens, phrase) => ` ${tokens.join(' ')} `.includes(` ${phrase} `);

/** Full names win. A lone first name or surname counts only if it is unique in the match. */
export function findPlayers(text, facts) {
  const tokens = words(text);
  const all = Object.values(facts.squads ?? {}).flat();
  const full = all.filter((n) => has(tokens, words(n).join(' ')));
  if (full.length) return full;
  const owners = new Map();
  for (const name of all) for (const part of words(name)) owners.set(part, [...(owners.get(part) ?? []), name]);
  return [...new Set(tokens.filter((t) => owners.get(t)?.length === 1).map((t) => owners.get(t)[0]))];
}

/** Teams by full name, or by either word of it ("the Hawks", "Deccan"). */
export function findTeams(text, facts) {
  const tokens = words(text);
  return Object.keys(facts.squads ?? {}).filter((team) => words(team).some((w) => tokens.includes(w)));
}
