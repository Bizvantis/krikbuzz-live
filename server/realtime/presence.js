// How many fans are watching, across all instances.
// Each instance writes its own socket count to a Redis hash every few seconds;
// the total is the sum of fresh entries. Without Redis it's the local count.
const KEY = 'krikbuzz:presence';
const FRESH_MS = 15_000;

export function createPresence({ redis, instanceId, localCount, intervalMs = 5000, onUpdate }) {
  let total = 0;

  async function refresh() {
    const mine = localCount();
    if (!redis) {
      total = mine;
    } else {
      try {
        await redis.hset(KEY, instanceId, `${mine}:${Date.now()}`);
        const all = await redis.hgetall(KEY);
        const now = Date.now();
        total = 0;
        for (const [id, v] of Object.entries(all)) {
          const [count, at] = v.split(':').map(Number);
          if (now - at < FRESH_MS) total += count;
          else await redis.hdel(KEY, id);
        }
      } catch {
        total = Math.max(total, mine);
      }
    }
    onUpdate?.(total);
  }

  const timer = setInterval(refresh, intervalMs);
  timer.unref();
  refresh();

  return {
    total: () => Math.max(total, localCount()),
    stop: () => clearInterval(timer),
  };
}
