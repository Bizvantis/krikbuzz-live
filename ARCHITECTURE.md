# Krikbuzz Live: Architecture

## 1. Diagram

```
                         ┌───────────────────────── Browser (React PWA) ─────────────────────────┐
                         │  REST snapshot ──► shared/engine.js ◄── WS balls (seq-ordered, deduped) │
                         │  reconnect: /ws?since=<lastSeq>, exp. backoff + jitter, gap → REST fill │
                         └───────────────▲──────────────────────────────────▲─────────────────────┘
                                         │ HTTPS (REST)                     │ WSS /ws
                               ┌─────────┴──────────────────────────────────┴─────────┐
                               │            Load balancer (nginx / platform)           │
                               └─────────┬──────────────────────────────────┬─────────┘
                                         │                                  │
        ┌────────────────────────────────▼───────┐        ┌─────────────────▼──────────────────────┐
        │ Instance A (LEADER)                    │        │ Instance B (follower)                   │
        │  Express API  ─ auth, predictions,     │        │  Express API                            │
        │                 chat, ask, simulate    │        │  WS hub ── ring buffer (2000 balls)     │
        │  WS hub ── ring buffer (2000 balls)    │        │  MatchProjection (engine state)         │
        │  MatchProjection (engine state)        │        │                                         │
        │  Simulator (holds pg advisory lock) ───┼──┐     │  (retries the lock every 2 s:           │
        │  Commentary worker (bounded queue)     │  │     │   takes over if A dies)                 │
        └───────▲───────────────┬────────────────┘  │     └────────▲────────────────────────────────┘
                │ subscribe     │ publish            │ INSERT       │ subscribe
                │               ▼                    ▼ ball         │
        ┌───────┴─────────────────────────┐   ┌──────────────────────────────────┐
        │ Redis pub/sub `krikbuzz:events` │   │ Postgres                          │
        │ + chat rate limit (ZSET + Lua)  │   │ users, matches, balls (seq PK),   │
        │ + presence hash                 │   │ predictions, chat, moderation_log,│
        └─────────────────────────────────┘   │ innings_summaries, push_subs      │
                                              └──────────────────────────────────┘
                 LLM (any OpenAI-compatible API: Groq default)
                 ▲ commentary (async)  ▲ moderation (sync, 2.5 s cap)  ▲ ask + summaries (fact sheet only)
```

Without `REDIS_URL` the bus is an in-process EventEmitter and the same code runs as one instance.

## 2. One delivery, end to end

1. **Leader only.** The simulator decides the outcome (`server/sim/outcomes.js`) and builds the ball with `seq = lastSeq + 1`.
2. It applies the ball to a **copy** of the state with the shared engine. The ball message carries the post-ball score.
3. `INSERT INTO balls`. `(match_id, seq)` is the primary key, so a seq can never be written twice.
4. **Only after the insert succeeds** does it publish to the bus. This is persist-then-publish: any ball a fan sees, a replay can also return.
5. Every instance (the leader too) receives the event. Its `MatchProjection` applies it in seq order, pushes it into the ring buffer, and the hub sends the **pre-serialised string** to every socket in the room. The JSON is built once per ball, not once per fan.
6. After publishing, off the critical path: prediction scoring when an over ends, AI commentary, the innings summary when an innings ends, and wicket push notifications.

## 3. Reconnect without missing a ball (the M3 contract)

`/ws?matchId=demo&since=<seq>`:

```
register client as "catching up"     ← live balls for it are buffered from here on
send balls with seq > since          ← from the in-memory ring if it covers `since`, else paged from Postgres
flush buffer, skipping seq ≤ lastSent
mark live
```

Registering **before** reading history closes the race. A ball bowled while we read is either in the history, in the buffer, or in both, and dedupe by seq removes the duplicate. History goes out in pages of 500, waiting for the socket to drain in between, so a long replay to a slow phone is paced instead of being cut off as a slow consumer. After the last page there is no `await` before the socket goes live, so nothing can slip in.

The client adds more guarantees (`web/src/lib/live.js`):
- it drops any `seq ≤ lastSeq` (duplicates);
- if a live ball skips a seq, it pauses, fetches `GET /balls?since=lastSeq` and continues. If that fetch fails it reconnects with its last good seq; it never applies a ball on top of a hole;
- after more than 10 minutes away it takes a fresh snapshot instead of replaying thousands of balls;
- a socket silent for 12 s while balls arrive every 2.5 s is treated as dead (mobile networks often drop without a close event).

Reconnects use exponential backoff with jitter, so a network blip across 100k fans doesn't turn into one synchronised spike.

**Verified** with `scripts/loadtest.js`:

| Scenario | Clients | Reconnects | Missing / dup / out-of-order | Live latency p99 |
|---|---|---|---|---|
| 1 instance, 30% churn | 200 | 62 | 0 / 0 / 0 | 43 ms |
| 2 instances + Redis + nginx, 30% churn | 200 | 57 | 0 / 0 / 0 | 141 ms |
| 2 instances + Redis, **leader killed mid-test** | 200 | 57 | 0 / 0 / 0 | 52 ms |

## 4. Data model

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id`, `email UNIQUE`, `password_hash` (bcrypt), `role CHECK (fan, admin)` | Signup always creates `fan`; admins come only from env seeding |
| `matches` | `id` (`demo`), `max_overs` | |
| `balls` | **PK `(match_id, seq)`**, `game`, `innings`, `over_no`, `payload JSONB`, `created_at = clock_timestamp()` | The event log. Everything else is a projection of it |
| `predictions` | **UNIQUE `(match_id, game, innings, over_no, user_id)`**, `bucket CHECK`, `status (pending/scored/void)`, `points` | One per fan per over, enforced by the DB |
| `chat_messages` | `id`, `match_id`, `user_id`, `text` | |
| `moderation_log` | `text`, `category`, `reason`, `source (filter/ai)` | Audit trail of what was blocked and why |
| `innings_summaries` | PK `(match_id, game, innings)`, `summary`, `highlights JSONB`, `source (ai/rules)` | G2 |
| `push_subscriptions` | `endpoint` PK, `subscription JSONB` | Bonus: wicket alerts |

**The demo match loops forever.** Match id `demo` runs one game after another (`game` 1, 2, 3...). `seq` never resets, so a client's `since` is always meaningful. A game's teams and toss come from a pure function of the game number (`shared/teams.js`), so any instance or browser can rebuild a game from its balls with nothing else.

## 5. Scoring engine (`shared/engine.js`)

One pure reducer, `applyBall(state, ball)`, shared by the simulator, each server's projection and the browser. It handles:
- legal balls only for overs; wides and no-balls add runs but not balls;
- the bowler is charged bat runs, wides and no-balls, never byes or leg byes;
- strike rotation on runs actually run, and a swap at the end of the over;
- free hits (set by a no-ball, kept through a wide, cleared by the next legal ball);
- wickets: the next batter comes in at the dismissed end, and run outs aren't credited to the bowler;
- maidens, fall of wickets, partnerships, the target, the chase and the result (win by runs, win by wickets with balls left, tie).

A unit test plays 30 full random games and checks the invariants on every ball: team runs = batters' runs + extras, no bowler bowls consecutive overs, bowling quotas hold, and replaying the log reproduces the same state.

**Anyone can check the score.** Because the browser has the same reducer, "Verify every ball" (`shared/audit.js`) downloads the game's raw balls, checks the seqs have no gap, re-scores every ball against the score line it carried, and compares the final card with the server's. A contract test runs the same audit against the live URL.

## 6. Predictions (M4)

- **Window:** the next over that has had no delivery yet (`predictionWindow()`, shared with the browser).
- **Locking, enforced twice:**
  1. At submit time against the in-memory projection: 409 `OVER_LOCKED`.
  2. At scoring time in SQL: a prediction only scores if `created_at < MIN(balls.created_at)` for that over. Both timestamps are Postgres `clock_timestamp()`, so a request that won a race on a lagging instance is voided, never scored.
- **Scoring:** one `UPDATE ... FROM first_ball` gives 10 for the exact bucket, 3 for the adjacent bucket, 0 otherwise. I read "3 for the next one" as the neighbouring bucket on either side.
- Overs that will never be bowled (all out, chase won) are set to `void`.
- The leaderboard (`RANK() OVER`) is pushed to every socket after each over.

## 7. AI design and guardrails

| Feature | Model sees | Guardrails | If the LLM fails |
|---|---|---|---|
| Commentary (M6a) | The facts of each ball, nothing else | One request covers every ball since the last one (at most one per 10 s, 12 balls waiting), 8 s timeout, skipped if nobody is watching. A line is rejected if it contains a number not in its own ball's data, or names a player from another ball in the batch | The template line already sent with the ball stays |
| Moderation (M5) | The message, as untrusted text | Local filter first (l33t, spacing, masks like `f*ck`, Hinglish), then an LLM classifier with a 2.5 s cap; results cached. A test corpus of 92 messages guards both directions: abuse is blocked, and "better" or "rotation" is not | Local filter only |
| Ask (M6b) | A **fact sheet** computed by code (cards, leaders with ties, chase maths) | Out-of-scope refusal list → LLM must return `{answerable, answer}` → people not in either squad are refused by name → **every number in the answer must exist in the fact sheet AND belong to the player it is quoted for** or the answer is discarded | Rule-based answers computed by code, else a refusal |
| Innings summary (G2) | Innings facts + highlight candidates computed by code | Same number guard | Deterministic summary + 3 highlights |

All calls go through one client with a **circuit breaker per model**: 5 failures in a row means 30 s of no calls, and a 429 means no calls until the provider's `retry-after`. Features on that model drop to their fallback straight away. Commentary has a model to itself, so when it runs out of quota, Ask and moderation don't.

**No API key on the live link.** The models run on Cloudflare Workers AI behind our own Worker. A public Worker needs protecting, or anyone could spend the daily allowance. A shared secret would have to be copied into two places, so the server creates an Ed25519 key pair on first boot, keeps it in Postgres, and signs `time.body` on each request. The Worker reads the public half from `/api/ai/public-key` and turns away anything unsigned, altered or older than a minute before a model runs. The trade-off: a captured request could be replayed for up to a minute, which costs a few tokens and changes nothing in the match.

**Fallbacks can hide a broken setup.** While preparing the release I found that the provider had retired both configured models; every feature would have kept "working" on its fallback. So the server now checks on boot that its models exist, and reports a missing one in the log and in `/api/stats`.

**"How do you stop the AI from inventing stats?"**
1. It never sees the database.
2. Maxima and ties are computed in code before the model sees anything.
3. It is told to refuse anything not in the facts.
4. Its output is checked mechanically, twice. A number that isn't in the facts kills the answer. So does a real number on the wrong person: "Rao has 79 runs" is rejected when 79 is the team's total.
5. It runs at temperature 0.

The response says where an answer came from (`source: ai | rules | refusal`), and the UI shows that badge.

### Win probability is not an LLM

`shared/winprob.js` plays the rest of the game 250 times with the simulator's own ball model (`shared/ballModel.js`) and counts who wins.
- **It runs in the fan's browser**, so it costs the server nothing at 100 fans or 100,000.
- **It is seeded with the ball's `seq`**, so every fan sees the same number.
- **It is calibrated.** A unit test over 300 games checks that when it says X%, that side wins about X% of the time (within 12 points in each quarter).
- **"What if the next ball is a six?"** runs the same estimate from the position after that ball. Both runs use the same seeds (the same luck), so the difference comes from the ball and not from the dice.
- "Ask the match" still refuses "who will win?": that is a prediction, not match data.

## 8. Trade-offs

- **Postgres advisory lock for leader election.** It's simple and has no extra infrastructure. Failover takes about 2–8 s, during which no balls are bowled. It needs a direct Postgres connection; a transaction-mode pooler would break the session lock.
- **One Redis channel for all events** keeps delivery ordered, which the seq-gap logic relies on. Many matches would need a channel per match.
- **Projection state in memory, rebuilt from the log on boot.** Fast and simple. A T10 game is at most about 140 balls to replay.
- **Moderation fails open (with the local filter) when the LLM is down.** Chat stays usable during an outage. Failing closed would block all chat whenever the provider rate-limits us.
- **JWT with the role inside the token.** Stateless and cheap. A role change applies when the token expires (7 days); a production system would add token versioning.
- **Only `ball` messages go to raw socket clients.** Chat, commentary and leaderboard are opt-in with `channels=all`. This keeps the contract stream pure and saves bandwidth for clients that only want the score.
- **`GET /balls` has no silent cap**, because the contract says "every ball after seq". The reply is streamed page by page, so server memory stays flat. The cost is a large download for `since=0` after days of play, which `BALL_RETENTION_HOURS` bounds by dropping old finished games.
- **Limits are per IP but generous for signup** (300/min), because thousands of Indian phones can share one carrier NAT address. Login counts only failures (30/min).
- **Passwords need 6 characters.** Longer is safer; this keeps the barrier low for a fan app and is one line to change.

## 9. What breaks first at 100,000 fans

In the order I'd expect it to fail:

1. **Chat fan-out.** 100k fans at up to 5 msgs/10 s each is up to 50k msgs/s in, and each message goes out to 100k sockets. That's impossible as one room. Fix: split chat into rooms of about 500 fans, sample a "top chat" for everyone, and run a cheap local classifier first with the LLM only for borderline cases.
2. **Sockets per instance.** Node handles roughly 20–50k idle sockets per process (file descriptors, about 10–30 KB each). Fix: more instances behind the LB. The design already supports N instances: the bus fans out and the ring buffer makes replay local.
3. **Reconnect storms after a deploy or network blip.** 100k replays at once. The ring buffer keeps them off Postgres, and client jitter spreads them out. Next steps: slow-start on the LB, and a snapshot + tail replay for clients that are very far behind.
4. **Prediction burst at over boundaries.** Up to 100k INSERTs in the seconds before a lock. Fix: queue writes (Redis stream → batched COPY), and keep the leaderboard as a Redis sorted set (`ZINCRBY`) instead of a SQL `RANK()`.
5. **LLM cost and rate limits.** Commentary is already one call per few balls regardless of viewer count, plus the "skip when nobody is watching" rule. Ask answers are cached per `(seq, question)`, so 10k fans asking "top scorer?" on the same ball cost one call.
6. **The Redis pub/sub single thread** at very high message rates. Fix: shard channels per match, or move to Redis Streams / NATS.
