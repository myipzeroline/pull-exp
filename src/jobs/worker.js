/**
 * Keep the worker lease: only the process holding it runs the Telegram reader (one Telegram session must never
 * run in two processes). A heartbeat every ~60 s (±25 %) renews the lease and publishes what this worker is doing;
 * losing the lease, or not reaching the database, means standing by. Without a lease this process holds it at once.
 */
export function startWorker({
  lease = null,
  heartbeatMs = 60_000,
  onHeldChange = null, // (held: boolean) => void — start/stop the Telegram reader
  extraState = null, // () => object published with each heartbeat (e.g. { telegram })
  log,
  timers = globalThis,
  random = Math.random,
}) {
  let held = !lease;
  let stopped = false;
  let handle = null;
  let running = null;

  async function heartbeat() {
    let ok = false;
    try {
      ok = await lease.acquire(extraState ? extraState() : {});
    } catch (err) {
      log.warn({ err: err.message }, 'could not renew the worker lease; standing by');
    }
    if (stopped) return;
    if (ok !== held) {
      log.info(ok ? 'this worker now reads results from Telegram' : 'another worker reads results from Telegram; standing by');
      held = ok;
      onHeldChange?.(held);
    }
    schedule(heartbeatMs * (0.75 + random() * 0.5));
  }

  function schedule(ms) {
    if (stopped) return;
    handle = timers.setTimeout(() => (running = heartbeat()), Math.max(0, Math.round(ms)));
  }

  if (lease) schedule(0);
  else onHeldChange?.(true);

  return {
    held: () => held,
    /** Stop the heartbeat and hand the lease back (only its holder can; a no-op otherwise). */
    async stop() {
      stopped = true;
      timers.clearTimeout(handle);
      await running;
      if (!lease) return;
      try {
        await lease.release();
      } catch (err) {
        log.warn({ err: err.message }, 'could not release the worker lease');
      }
    },
  };
}
