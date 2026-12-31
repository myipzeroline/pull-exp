// Open or close lotteries by their results: open while a result arrived within the last 35 days, closed after that.
// (The government lottery draws twice a month, sometimes 17 days apart; 35 days leaves room for holidays.)
const DAY_MS = 86_400_000;
const BANGKOK_MS = 7 * 3_600_000;

/** Runs once at start, then every `everyMs`; meant for the one worker holding the lease. */
export function createStatusKeeper({ repos, log, timers = globalThis, now = () => new Date(), everyMs = 3_600_000, days = 35 }) {
  let handle = null;
  let stopped = true;

  async function runOnce() {
    const since = new Date(now().getTime() + BANGKOK_MS - days * DAY_MS).toISOString().slice(0, 10);
    try {
      const changes = await repos.lotteries.syncActive({ since });
      if (changes.opened.length || changes.closed.length) {
        log.info(changes, 'lottery status follows its results');
        await repos.audit?.record({ actor: null, action: 'lottery.auto_status', target: null, details: changes });
      }
    } catch (err) {
      log.warn({ err: err.message }, 'could not update the lottery status; trying again later');
    }
  }

  function schedule(ms) {
    if (stopped) return;
    handle = timers.setTimeout(async () => {
      await runOnce();
      schedule(everyMs);
    }, ms);
  }

  return {
    runOnce,
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(0);
    },
    stop() {
      stopped = true;
      timers.clearTimeout(handle);
      handle = null;
    },
  };
}
