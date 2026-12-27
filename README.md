# Krikbuzz Live 🏏

A real-time cricket match centre you can leave open for a whole match. A simulated T10 match runs forever (match id `demo`, one ball every 2.5 s). Every ball reaches every fan in well under a second. A fan who loses network catches up on every missed ball, in order. There are next-over predictions with a live leaderboard, moderated fan chat, and an AI that only answers from the match data.

**Live:** https://krikbuzz-live-n8v1.onrender.com · **Architecture:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

| Role | Email | Password |
|---|---|---|
| Admin (can use `/simulate` and the Control room under **More**) | `admin@krikbuzz.dev` | `Admin-Yvyy5szYvG1o` |
| Fan | `fan@krikbuzz.dev` | `Fan-xlroUhYyE2IA` |

These are throwaway demo accounts for reviewers. Or sign up with any email. New accounts are always `fan`.

## Try these first (2 minutes)

1. Open the live link. The score, ball chips and Manhattan chart update every ball.
2. **More → "Drop my connection for 8 s".** The status pill goes Offline, then a toast says *"Replayed N balls you missed (#a to #b), in order"*. That is the reconnect contract (M3), visible on screen.
3. **Predict:** pick a bucket for the next over and watch it lock when the over starts. It's scored when the over ends (+10 exact, +3 neighbouring bucket), and the leaderboard updates live.
4. **Chat:** send a message, then try `f*ck` or `ch*tiya`: HTTP 422 with a reason. Send 6 quickly: HTTP 429 with a countdown.
5. **Ask:** "Who is the top scorer?" gives an answer badged **DATA/AI** (checked against the scorecard). "Who will win?" is refused with **NOT IN DATA**. The 🎤 button asks by voice.
6. **Win probability:** the worm moves with every ball. Tap **"What if the next ball is a… Six"** to see how far it would swing. Your own phone computes both, and every fan sees the same numbers.
7. **Don't trust the score, check it:** **More → "Verify every ball"**. Your device downloads the raw ball log, scores the whole game again and compares the result with the server's scorecard.
8. **Go offline:** switch on aeroplane mode and reload. The scorecard still opens, and catches up ball by ball when you return.
9. **Admin → More → Control room:** force a wicket (and get a push notification if alerts are on), or fast-forward 30 balls to the end of the innings and see the AI innings summary.

## Feature status

| # | Requirement | Status | Where |
|---|---|---|---|
| M1 | Signup/login, bcrypt, JWT bearer, fan/admin enforced on the server | ✅ | `server/services/auth.js`, `server/app.js` |
| M2 | Every delivery stored with a seq; scoreboard runs/wkts/overs (legal balls only)/run rate | ✅ | `shared/engine.js`, `balls` table |
| M3 | WS fan-out < 1 s; reconnect with `since` replays missed balls in order before live ones | ✅ verified with 200 clients, 0 missing | `server/realtime/hub.js`, `web/src/lib/live.js` |
| M4 | Predictions locked when the over starts, one per fan per over (DB unique), scored 10/3, live leaderboard | ✅ | `server/services/predictions.js` |
| M5 | Realtime chat, 5 msgs / 10 s sliding window (429), AI moderation (422) | ✅ | `server/services/chat.js`, `server/ai/moderation.js` |
| M6a | One AI commentary line per ball, from that ball's data only, never blocking the feed | ✅ (template line instantly; AI lines follow in small batches, so a rate-limited plan still covers every ball) | `server/ai/commentary.js` |
| M6b | Ask the match: grounded, never invents a number, refuses what the data can't answer | ✅ number-guarded | `server/ai/ask.js`, `server/ai/guard.js` |
| M7 | Mobile-first responsive UI, loading/empty/error states, keyboard + screen reader basics | ✅ | `web/src` |
| G1 | WS hub across 2 instances with Redis pub/sub | ✅ `docker compose --profile scale` + leader failover tested | `server/realtime/bus.js`, `server/sim/leader.js` |
| G2 | AI innings summary with 3 highlights | ✅ | `server/ai/summary.js` |
| Bonus | Push notifications for wickets | ✅ Web Push (VAPID) + in-tab fallback | `server/services/push.js`, `web/public/sw.js` |
| Bonus | PWA that works offline for the scorecard | ✅ installable, last scorecard served offline | `web/public/sw.js` |
| Bonus | Voice "Ask the match" | ✅ Web Speech API, en-IN, optional read-aloud | `web/src/components/Ask.jsx` |

Extras: a **calibrated win-probability worm** with a **"What if?"** for the next ball, computed on each fan's device (`shared/winprob.js`), a **"Verify every ball"** audit that re-scores the game in the browser (`shared/audit.js`), a leader-elected simulator (Postgres advisory lock, automatic failover), a "drop my connection" demo button, a live `/api/stats` "Under the hood" panel, admin controls to force or fast-forward balls, a Manhattan chart, and a scorecard with fall of wickets.

## Required contract

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | `{ "status": "ok" }` |
| POST | `/api/auth/signup` `{email,password,name}` | 201 `{ token, user }` · 409 duplicate · 400 invalid |
| POST | `/api/auth/login` `{email,password}` | 200 `{ token, user }` · 401 |
| GET | `/api/matches` | `{ matches: [...] }` |
| GET | `/api/matches/:id/balls?since=<seq>` | `{ balls: [...] }`: every ball with `seq > since`, in order, streamed. Optional `&limit=` for pages, with `hasMore` |
| WS | `/ws?matchId=<id>&since=<seq>` | Each ball is `{"type":"ball","seq":<int>,...}`. Missed balls are replayed first. Add `&channels=all` for chat/commentary/leaderboard events |
| POST | `/api/matches/:id/predictions` `{innings, over, bucket}` | Bearer. `over` is **0-based** like cricket notation (over `4` = balls 4.1–4.6). `bucket` ∈ `0-5`, `6-10`, `11+`. 201 · 409 locked or duplicate |
| GET | `/api/matches/:id/leaderboard` | `{ entries: [{rank, name, points, exact, predictions}], me }` |
| POST | `/api/matches/:id/chat` `{text}` | Bearer. 201 · 422 moderation · 429 rate limit (`retryAfter`) |
| POST | `/api/matches/:id/ask` `{question}` | `{ answer, source: "ai"\|"rules"\|"refusal", grounded, asOfSeq }` |
| POST | `/api/matches/:id/simulate` | **Admin only** (401/403). Body `{action}`: `bowl` (default), `force` + `outcome` (`W`,`4`,`6`,`0`,`wd`,`nb`...), `pause` + `seconds` (≤ 60), `resume`, `burst` + `balls`, `speed` + `ballMs` |

Helpers: `GET /api/matches/:id` (snapshot + `predictionWindow`), `GET /api/matches/:id/predictions/me`, `GET /api/matches/:id/chat`, `GET /api/matches/:id/summaries`, `GET /api/stats`.

A ball message looks like this:

```json
{"type":"ball","matchId":"demo","seq":412,"game":3,"innings":2,"over":7,"ball":3,"legal":true,
 "batter":"Joel DSouza","nonStriker":"Sanjay Shetty","bowler":"Naveen Kumar","runs":4,"extra":null,"wicket":null,
 "freeHit":false,"label":"4","score":{"innings":2,"team":"CYC","runs":71,"wickets":2,"legalBalls":45,"overs":"7.3",
 "runRate":9.47,"target":85,"need":14,"ballsLeft":15,"requiredRate":5.6},
 "commentary":"FOUR! Cracking shot from DSouza, races to the rope.","commentarySource":"template","ts":1766334000000}
```

## Run locally

Needs Node ≥ 20 and Docker.

```bash
cp .env.example .env          # then set JWT_SECRET, ADMIN_PASSWORD, DEMO_FAN_PASSWORD (and LLM_API_KEY for AI)
npm install
npm run db:up                 # Postgres on :5433, Redis on :6380
npm run build                 # builds the web client into web/dist
npm run dev                   # http://localhost:8080
```

For frontend hot reload, run `npm run dev:web` (http://localhost:5173, proxies `/api` and `/ws`).

**No LLM key?** Everything still works: commentary uses templates, moderation uses the local filter, and Ask answers from rules. Set `LLM_KEYLESS=true` to get AI commentary, summaries and some Ask answers from a public API without a key (see [AI provider](#ai-provider)). Or add a [Groq](https://console.groq.com) key in `LLM_API_KEY` to switch on the AI paths. Any OpenAI-compatible API works (see `.env.example`). On boot the log says whether the configured models are available. A free plan's daily request limit runs out after a while: the app then falls back by itself, and a paid plan keeps AI commentary on all day (set `AI_COMMENTARY_GAP_MS=0` there).

**Two instances + Redis (G1):**

```bash
docker compose --profile scale up -d --build   # app1 + app2 + redis + postgres + nginx on :8090
node scripts/loadtest.js --url http://localhost:8090 --clients 200 --seconds 30 --churn 0.3
docker stop krikbuzz-live-app1-1               # kill the leader: the other instance takes over in about 2 s
```

## Tests

```bash
npm test                                    # 153 unit tests: engine, ball model, win probability, audit, LLM client, guard, ask, moderation corpus, rate limiter
npm run test:contract                       # 26 contract tests against a running server (default http://localhost:8080)
BASE_URL=https://<live-url> ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run test:contract   # same tests against the deploy
node scripts/loadtest.js --url https://<live-url> --clients 50 --seconds 60 --churn 0.2
```

CI (`.github/workflows/ci.yml`) runs the unit and contract tests against a real Postgres on every push.

Load-test results (2.5 s balls):

| Setup | Clients | Reconnects | Missing / dup / out-of-order | p50 / p99 latency |
|---|---|---|---|---|
| **Live link** (Render free plan, Singapore) | 50 | 9 | 0 / 0 / 0 | 196 / 208 ms |
| 1 instance, local | 200 | 62 | 0 / 0 / 0 | 25 / 43 ms |
| 2 instances + Redis + nginx, local | 200 | 57 | 0 / 0 / 0 | 36 / 141 ms |
| 2 instances + Redis, leader killed mid-test, local | 200 | 57 | 0 / 0 / 0 | 20 / 52 ms |

## Deploy

Render ([render.yaml](render.yaml)): New → Blueprint → this repo. There is nothing to fill in: it creates the web service and Postgres, generates `JWT_SECRET`, sets the public demo accounts above, and makes its own push keys on first boot. `LLM_API_KEY` is optional and can be added in the dashboard later. The free plan sleeps after 15 idle minutes, which would pause the "always live" match, so `KEEP_AWAKE` makes the server request its own health check every 5 minutes. Any host that runs Node or Docker works (Railway, Fly.io, a VM), as long as Postgres is a direct connection (not a transaction pooler), because leader election uses a session advisory lock.

## Project layout

```
shared/      engine.js (scoring reducer), ballModel.js (outcome odds), winprob.js (win probability, what if), audit.js (re-score and compare), teams.js
server/      index.js (boot), app.js (HTTP API), config.js, http.js
  realtime/  hub.js (WebSocket + replay), projection.js (state + ring buffer), bus.js (local/Redis), presence.js
  sim/       simulator.js, outcomes.js (ball model), leader.js (advisory-lock election)
  ai/        llm.js (client + circuit breaker), ask.js, rules.js, entities.js, facts.js, guard.js, moderation.js, lexicon.js, commentary.js, summary.js, templates.js
  services/  auth.js, predictions.js, chat.js, rateLimiter.js, push.js
  db/        schema.sql, index.js
web/         React + Vite PWA (src/lib/live.js is the reconnecting client)
tests/       unit/ (node:test), contract/ (runs against any URL)
scripts/     loadtest.js
```

## AI provider

The client speaks the OpenAI chat format, so the provider is only configuration:

| | Without a key (**the live link today**) | With `LLM_API_KEY` (Groq by default) |
|---|---|---|
| Provider | [Pollinations](https://pollinations.ai) public API, one answer per 45 s | `openai/gpt-oss-20b` for commentary, `openai/gpt-oss-120b` for the rest, each with its own quota |
| Commentary | AI, in one batch about once a minute. The template line shows until then | AI, a batch every 10 s |
| Innings summary | AI, waits for a free slot | AI |
| Ask the match | AI when a slot is free, otherwise rules over the same facts | AI, with rules as the fallback |
| Chat moderation | Local filter only: this API is too slow to hold a message for | Local filter, then AI |

The number guard applies to every AI answer in both modes. Without a key, questions put to Ask go to Pollinations; chat messages and account details never do.

## AI usage log

This project was built with an AI coding tool, Claude Code, working from my prompts and decisions. The right-hand column is how each part was verified.

| Area | What the AI tool did | How it was checked |
|---|---|---|
| Architecture | Proposed the event-log design, the replay handshake and leader election | Trade-offs written up in ARCHITECTURE.md; failover tested by killing the leader mid-match |
| Scoring engine and simulator | Wrote `applyBall`, the ball model and the win probability | Unit tests for the cricket rules, full random games, a calibration test over 300 games |
| Realtime hub and client | Wrote the replay, buffering, backoff and gap fill | Load tests with 50 and 200 clients that randomly disconnect: no ball missing or out of order |
| AI features | Wrote the fact sheet, number guard, moderation filter and batched commentary | Tests against a fake LLM that invents numbers, and a corpus of allowed and abusive messages |
| Frontend | Wrote the components, styles and accessibility | Used in a browser at phone and desktop sizes, and offline |
| Audit before submitting | Attacked the running app and fixed what broke | Regression tests: a malformed upgrade that crashed the server, "better" blocked as spam, team totals credited to a player, retired LLM models |
