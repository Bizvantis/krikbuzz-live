-- Idempotent schema, applied on every boot.

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  max_overs  INT  NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The ball log. (match_id, seq) is the primary key, so a sequence number can
-- never be written twice, even if two simulators were to race.
-- created_at uses clock_timestamp() (real time, not transaction start): it is
-- the authority for "has this over started?" when scoring predictions.
CREATE TABLE IF NOT EXISTS balls (
  match_id   TEXT     NOT NULL REFERENCES matches(id),
  seq        BIGINT   NOT NULL,
  game       INT      NOT NULL,
  innings    SMALLINT NOT NULL,
  over_no    SMALLINT NOT NULL,
  payload    JSONB    NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_over_idx ON balls (match_id, game, innings, over_no);

CREATE TABLE IF NOT EXISTS predictions (
  id          BIGSERIAL PRIMARY KEY,
  match_id    TEXT     NOT NULL REFERENCES matches(id),
  game        INT      NOT NULL,
  innings     SMALLINT NOT NULL,
  over_no     SMALLINT NOT NULL,
  user_id     BIGINT   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bucket      TEXT     NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status      TEXT     NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  actual_runs INT,
  points      INT      NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  scored_at   TIMESTAMPTZ,
  -- One prediction per fan per over, enforced by the database itself.
  UNIQUE (match_id, game, innings, over_no, user_id)
);
CREATE INDEX IF NOT EXISTS predictions_lb_idx ON predictions (match_id, status, user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT   NOT NULL REFERENCES matches(id),
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT   NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_idx ON chat_messages (match_id, id DESC);

-- Audit trail of what moderation blocked and why.
CREATE TABLE IF NOT EXISTS moderation_log (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT   NOT NULL,
  user_id    BIGINT,
  text       TEXT   NOT NULL,
  category   TEXT   NOT NULL,
  reason     TEXT,
  source     TEXT   NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id   TEXT     NOT NULL,
  game       INT      NOT NULL,
  innings    SMALLINT NOT NULL,
  summary    TEXT     NOT NULL,
  highlights JSONB    NOT NULL,
  source     TEXT     NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game, innings)
);

-- Values the server creates for itself once and every instance shares (e.g. push keys).
CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint     TEXT PRIMARY KEY,
  user_id      BIGINT REFERENCES users(id) ON DELETE CASCADE,
  match_id     TEXT NOT NULL,
  subscription JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
