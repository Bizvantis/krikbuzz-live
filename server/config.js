import 'dotenv/config';
import crypto from 'node:crypto';
import os from 'node:os';

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

if (isProd && !env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

// No key, but LLM_KEYLESS=true: use a public API that needs none. It answers once
// per 45 s, so everything shares one model and commentary asks for bigger batches.
const keyless = !env.LLM_API_KEY && env.LLM_KEYLESS === 'true';
const KEYLESS_MODEL = 'openai-fast';

export const config = {
  isProd,
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''),
  keepAwake: env.KEEP_AWAKE === 'true',
  port: num(env.PORT, 8080),
  instanceId: env.INSTANCE_ID || `${os.hostname()}-${crypto.randomBytes(2).toString('hex')}`,
  databaseUrl: env.DATABASE_URL || 'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz',
  databaseSsl: env.DATABASE_SSL === 'true',
  redisUrl: env.REDIS_URL || '',
  jwtSecret: env.JWT_SECRET || 'dev-only-insecure-secret-change-me',
  jwtTtl: env.JWT_TTL || '7d',
  corsOrigin: env.CORS_ORIGIN || '',

  admin: { email: env.ADMIN_EMAIL || '', password: env.ADMIN_PASSWORD || '', name: env.ADMIN_NAME || 'Match Admin' },
  demoFan: { email: env.DEMO_FAN_EMAIL || '', password: env.DEMO_FAN_PASSWORD || '', name: env.DEMO_FAN_NAME || 'Demo Fan' },

  sim: {
    enabled: env.SIM_ENABLED !== 'false',
    matchId: 'demo',
    ballMs: Math.min(3000, Math.max(500, num(env.SIM_BALL_MS, 2500))),
    maxOvers: Math.min(20, Math.max(2, num(env.SIM_OVERS, 10))),
  },

  ws: {
    ringSize: num(env.WS_RING_SIZE, 2000),
    maxBufferedBytes: num(env.WS_MAX_BUFFERED_BYTES, 1_000_000),
    heartbeatMs: 25_000,
  },

  chat: { limit: num(env.CHAT_RATE_LIMIT, 5), windowMs: num(env.CHAT_RATE_WINDOW_MS, 10_000), maxLength: 280 },

  llm: {
    keyless,
    baseUrl: (keyless ? env.LLM_KEYLESS_URL || 'https://text.pollinations.ai/openai' : env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY || '',
    fastModel: keyless ? KEYLESS_MODEL : env.LLM_FAST_MODEL || 'openai/gpt-oss-20b',
    smartModel: keyless ? KEYLESS_MODEL : env.LLM_SMART_MODEL || 'openai/gpt-oss-120b',
    timeoutMs: num(env.LLM_TIMEOUT_MS, keyless ? 8000 : 4000),
    reasoningEffort: env.LLM_REASONING_EFFORT || '', // empty = 'low' for gpt-oss, unset for the rest
    commentaryEnabled: env.AI_COMMENTARY !== 'false',
    commentaryGapMs: num(env.AI_COMMENTARY_GAP_MS, keyless ? 60_000 : 10_000),
    commentaryMaxWaiting: keyless ? 30 : 12,
    commentaryTimeoutMs: keyless ? 25_000 : 8000,
  },

  push: {
    publicKey: env.VAPID_PUBLIC_KEY || '',
    privateKey: env.VAPID_PRIVATE_KEY || '',
    subject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
  },

  ballRetentionHours: num(env.BALL_RETENTION_HOURS, 0),
};
