// Leader election with a Postgres advisory lock.
// Every instance tries to take the lock; exactly one gets it and runs the
// simulator. The lock lives on a dedicated connection, so if the leader
// crashes or loses its DB connection, Postgres releases the lock and another
// instance takes over within a few seconds. No ZooKeeper, no extra service.
// (Needs a direct Postgres connection, not a transaction-mode pgbouncer.)
import { log } from '../log.js';

export function runWhenLeader({ pool, lockKey, onElected, onDemoted, retryMs = 2000, probeMs = 10_000 }) {
  let term = null; // the current leadership: { client, onError, probe }
  let stopped = false;
  let retryTimer = null;

  function retry() {
    clearTimeout(retryTimer); // never more than one attempt pending
    if (!stopped) retryTimer = setTimeout(attempt, retryMs);
  }

  // Both the connection's error event and the health probe can report the same
  // failure. Only the first report for a given term does anything.
  function endTerm(t, reason) {
    if (term !== t) return;
    term = null;
    clearInterval(t.probe);
    log.warn('lost leadership', { reason });
    onDemoted?.();
    t.client.release(true); // destroy it: this also frees the lock if it is still held
    retry();
  }

  async function attempt() {
    if (stopped || term) return;
    let client = null;
    const t = {};
    const onError = (err) => endTerm(t, err.message);
    try {
      client = await pool.connect();
      client.on('error', onError);
      const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [lockKey]);
      if (stopped || !rows[0].ok) {
        // The pool hands the same connection out again on the next attempt, so
        // the listener has to come off or one would pile up every retry.
        client.off('error', onError);
        client.release(stopped);
        return retry();
      }
      Object.assign(t, { client });
      term = t;
      log.info('elected leader: this instance runs the simulator');
      // Probe the lock connection so a silent drop is noticed quickly.
      t.probe = setInterval(() => client.query('SELECT 1').catch((err) => endTerm(t, err.message)), probeMs);
      await onElected();
    } catch (err) {
      log.warn('leader election attempt failed', { err: err.message });
      if (term === t) return endTerm(t, err.message);
      if (client && !t.client) client.release(true);
      retry();
    }
  }

  attempt();

  return {
    status: () => ({ leader: term !== null }),
    async stop() {
      stopped = true;
      clearTimeout(retryTimer);
      const t = term;
      term = null;
      if (!t) return;
      clearInterval(t.probe);
      await t.client.query('SELECT pg_advisory_unlock($1)', [lockKey]).catch(() => {});
      t.client.release(true);
    },
  };
}
