// Leader election with a Postgres advisory lock.
// Every instance tries to take the lock; exactly one gets it and runs the
// simulator. The lock lives on a dedicated connection, so if the leader
// crashes or loses its DB connection, Postgres releases the lock and another
// instance takes over within a few seconds. No ZooKeeper, no extra service.
// (Needs a direct Postgres connection, not a transaction-mode pgbouncer.)
import { log } from '../log.js';

export function runWhenLeader({ pool, lockKey, onElected, onDemoted, retryMs = 2000 }) {
  let client = null;
  let leader = false;
  let stopped = false;
  let retryTimer = null;
  let healthTimer = null;

  const status = () => ({ leader });

  function lost(reason) {
    clearInterval(healthTimer);
    if (leader) {
      leader = false;
      log.warn('lost leadership', { reason });
      onDemoted?.();
    }
    if (client) {
      client.release(true);
      client = null;
    }
    if (!stopped) retryTimer = setTimeout(attempt, retryMs);
  }

  async function attempt() {
    if (stopped) return;
    try {
      client = await pool.connect();
      client.on('error', (err) => lost(err.message));
      const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [lockKey]);
      if (rows[0].ok) {
        leader = true;
        log.info('elected leader: this instance runs the simulator');
        // Probe the lock connection so a silent drop is noticed quickly.
        healthTimer = setInterval(() => client?.query('SELECT 1').catch((err) => lost(err.message)), 10_000);
        await onElected();
        return;
      }
      client.release();
      client = null;
    } catch (err) {
      log.warn('leader election attempt failed', { err: err.message });
      if (client) {
        client.release(true);
        client = null;
      }
    }
    retryTimer = setTimeout(attempt, retryMs);
  }

  attempt();

  return {
    status,
    async stop() {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(healthTimer);
      if (client) {
        await client.query('SELECT pg_advisory_unlock($1)', [lockKey]).catch(() => {});
        client.release();
        client = null;
      }
    },
  };
}
