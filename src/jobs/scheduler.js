/**
 * Run the scraper jobs with no fixed timing (a fixed beat is what bot filters look for, and it is wasted work):
 * - poll-latest: a random 5–20 s after start, then whenever `planPoll` says — soon while a result is due,
 *   otherwise just after the next draw time; after a failure later and later (capped at the idle interval);
 * - sync-history: `historyIntervalMs` ±25 % after its last run (also across restarts), never sooner than 1–5 min after start;
 * - while the fetcher is paused (the source pushed back) neither job runs until the pause is over;
 * - with a `lease`, only the worker holding it runs jobs; a heartbeat renews it and publishes what this worker is doing.
 * Runs never overlap; every run is recorded in job_status; failures are logged and never thrown.
 */
export function startScheduler({
  jobs,
  repos,
  log,
  pollIntervalMs,
  idlePollIntervalMs = pollIntervalMs * 5,
  historyIntervalMs,
  historyLastRunAt = null,
  planPoll = null,
  fetcherState = () => ({ coolingDownUntil: null }),
  lease = null,
  heartbeatMs = 60_000,
  timers = globalThis,
  now = () => new Date(),
  random = Math.random,
}) {
  const controller = new AbortController();
  const handles = new Map();
  const inFlight = new Set();
  const between = (low, high) => low + random() * (high - low);
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  const state = { poll: { mode: null, due: 0, nextAt: null, nextDrawAt: null }, history: { nextAt: null, running: false } };
  let held = !lease;
  let pollFailures = 0;

  async function run(name) {
    const startedAt = now();
    try {
      const stats = await jobs[name]({ signal: controller.signal });
      await record(name, { startedAt, finishedAt: now(), ok: true, stats });
      return true;
    } catch (err) {
      log.error({ job: name, err: err.message }, 'job failed');
      await record(name, { startedAt, finishedAt: now(), ok: false, error: err.message });
      return false;
    }
  }

  async function record(name, entry) {
    try {
      await repos.jobStatus.record(name, entry);
    } catch (err) {
      log.error({ job: name, err: err.message }, 'could not record job status');
    }
  }

  function at(name, delayMs, fn) {
    if (controller.signal.aborted) return;
    const ms = Math.max(0, Math.round(delayMs));
    if (name === 'poll-latest') state.poll.nextAt = iso(now().getTime() + ms);
    if (name === 'sync-history') state.history.nextAt = iso(now().getTime() + ms);
    handles.set(name, timers.setTimeout(async () => {
      const running = fn();
      inFlight.add(running);
      await running;
      inFlight.delete(running);
    }, ms));
  }

  /** How long to hold off because the source asked us to pause (0 = go). */
  function pausedFor() {
    const until = fetcherState()?.coolingDownUntil;
    const t = now().getTime();
    return until && until > t ? until - t + between(5_000, 60_000) : 0;
  }

  const standbyMs = () => between(heartbeatMs, 2 * heartbeatMs);

  async function pollTick() {
    const wait = pausedFor();
    if (wait) return at('poll-latest', wait, pollTick);
    if (!held) return at('poll-latest', standbyMs(), pollTick);
    const ok = await run('poll-latest');
    let delayMs;
    if (!ok) {
      pollFailures += 1;
      delayMs = Math.min(idlePollIntervalMs, pollIntervalMs * 2 ** pollFailures) * (1 + 0.5 * random());
    } else {
      pollFailures = 0;
      try {
        const plan = planPoll ? await planPoll() : null;
        if (plan) Object.assign(state.poll, { mode: plan.mode, due: plan.due.length, nextDrawAt: iso(plan.nextDrawAt?.getTime()) });
        delayMs = plan?.delayMs ?? pollIntervalMs * (1 + 0.5 * random());
      } catch (err) {
        log.warn({ err: err.message }, 'could not plan the next poll; using the default gap');
        delayMs = pollIntervalMs * (1 + 0.5 * random());
      }
    }
    at('poll-latest', pausedFor() || delayMs, pollTick);
  }

  async function historyTick() {
    const wait = pausedFor();
    if (wait) return at('sync-history', wait, historyTick);
    if (!held) return at('sync-history', standbyMs(), historyTick);
    state.history.running = true;
    await run('sync-history');
    state.history.running = false;
    at('sync-history', pausedFor() || historyIntervalMs * between(0.75, 1.25), historyTick);
  }

  function snapshot() {
    const src = fetcherState() ?? {};
    return {
      poll: { ...state.poll },
      history: { ...state.history },
      source: { coolingDownUntil: iso(src.coolingDownUntil), reason: src.reason ?? null, status: src.status ?? null, streak: src.streak ?? 0 },
    };
  }

  async function heartbeat() {
    let ok = false;
    try {
      ok = await lease.acquire(snapshot());
    } catch (err) {
      log.warn({ err: err.message }, 'could not renew the scraper lease; standing by');
    }
    if (ok !== held) log.info(ok ? 'this worker now fetches from the source' : 'another worker fetches from the source; standing by');
    held = ok;
    at('heartbeat', heartbeatMs * between(0.75, 1.25), heartbeat);
  }

  const historyFirstMs = () => {
    const soonest = between(60_000, 300_000);
    if (!historyLastRunAt) return soonest;
    const dueAt = new Date(historyLastRunAt).getTime() + historyIntervalMs * between(0.75, 1.25);
    return Math.max(soonest, dueAt - now().getTime());
  };

  if (lease) at('heartbeat', 0, heartbeat);
  at('poll-latest', between(5_000, 20_000), pollTick);
  at('sync-history', historyFirstMs(), historyTick);

  return {
    /** What this worker is doing (also published through the lease). */
    snapshot,
    /** Stop scheduling, signal running jobs to stop early, wait for them, and hand the lease back. */
    async stop() {
      controller.abort();
      for (const handle of handles.values()) timers.clearTimeout(handle);
      await Promise.allSettled([...inFlight]);
      if (lease && held) {
        try {
          await lease.release();
        } catch (err) {
          log.warn({ err: err.message }, 'could not release the scraper lease');
        }
      }
    },
  };
}
