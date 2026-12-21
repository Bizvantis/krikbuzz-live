// Sliding-window rate limiter: at most `limit` hits per `windowMs`, per key.
// In memory for one instance; in Redis (sorted set + Lua, atomic) when Redis is
// configured, so the limit holds across every instance behind the balancer.

const LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return {0, tonumber(oldest[2]) + window - now}
end
redis.call('ZADD', key, now, ARGV[4])
redis.call('PEXPIRE', key, window)
return {1, 0}
`;

export function createRateLimiter({ redis, limit, windowMs, prefix = 'rl' }) {
  if (redis) {
    let seq = 0;
    return {
      async hit(key) {
        const now = Date.now();
        const [ok, retryMs] = await redis.eval(LUA, 1, `${prefix}:${key}`, now, windowMs, limit, `${now}-${seq++}-${Math.random()}`);
        return { allowed: ok === 1, retryAfterMs: Number(retryMs) };
      },
    };
  }
  const hits = new Map();
  return {
    async hit(key) {
      const now = Date.now();
      const list = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
      if (list.length >= limit) {
        hits.set(key, list);
        return { allowed: false, retryAfterMs: list[0] + windowMs - now };
      }
      list.push(now);
      hits.set(key, list);
      if (hits.size > 50_000) hits.delete(hits.keys().next().value);
      return { allowed: true, retryAfterMs: 0 };
    },
  };
}
