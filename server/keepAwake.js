// Free hosting plans put an idle server to sleep, and a sleeping server bowls no
// balls. When KEEP_AWAKE is on, the server requests its own public address often
// enough to count as visited. It cannot wake a server that is already asleep.
import { config } from './config.js';
import { log } from './log.js';

const EVERY_MS = 5 * 60_000;

export function startKeepAwake({ url = config.publicUrl, everyMs = EVERY_MS } = {}) {
  if (!config.keepAwake || !url) return null;
  const timer = setInterval(async () => {
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) log.warn('keep-awake ping failed', { status: res.status });
    } catch (err) {
      log.warn('keep-awake ping failed', { err: err.message });
    }
  }, everyMs);
  timer.unref();
  log.info('keep-awake on', { url, everyMs });
  return timer;
}
