/**
 * Run the scraper jobs forever:
 * - poll-latest immediately, then `pollIntervalMs` after each run finishes (runs never overlap),
 * - sync-history after `historyInitialDelayMs`, then every `historyIntervalMs`.
 * Every run is recorded in job_status; failures are logged and never thrown.
 */
export function startScheduler({
  jobs,
  repos,
  log,
  pollIntervalMs,
  historyIntervalMs,
  historyInitialDelayMs = 30000,
  timers = globalThis,
  now = () => new Date(),
}) {
  const controller = new AbortController();
  const handles = new Map();
  const inFlight = new Set();

  async function run(name) {
    const startedAt = now();
    try {
      const stats = await jobs[name]({ signal: controller.signal });
      await record(name, { startedAt, finishedAt: now(), ok: true, stats });
    } catch (err) {
      log.error({ job: name, err: err.message }, 'job failed');
      await record(name, { startedAt, finishedAt: now(), ok: false, error: err.message });
    }
  }

  async function record(name, entry) {
    try {
      await repos.jobStatus.record(name, entry);
    } catch (err) {
      log.error({ job: name, err: err.message }, 'could not record job status');
    }
  }

  function schedule(name, delayMs, intervalMs) {
    if (controller.signal.aborted) return;
    const handle = timers.setTimeout(async () => {
      const running = run(name);
      inFlight.add(running);
      await running;
      inFlight.delete(running);
      schedule(name, intervalMs, intervalMs);
    }, delayMs);
    handles.set(name, handle);
  }

  schedule('poll-latest', 0, pollIntervalMs);
  schedule('sync-history', historyInitialDelayMs, historyIntervalMs);

  return {
    /** Stop scheduling, signal running jobs to stop early, and wait for them. */
    async stop() {
      controller.abort();
      for (const handle of handles.values()) timers.clearTimeout(handle);
      await Promise.allSettled([...inFlight]);
    },
  };
}
