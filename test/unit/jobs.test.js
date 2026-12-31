import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPollLatest } from '../../src/jobs/poll-latest.js';
import { createSyncHistory } from '../../src/jobs/sync-history.js';
import { startScheduler } from '../../src/jobs/scheduler.js';
import { SourceBlockedError, SourceDownError, KitDataNotFoundError } from '../../src/source/errors.js';
import { makeKitHtml, rawDraw } from '../helpers/kit-html.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
const noSleep = async () => {};

/** Fetcher double serving fixed HTML per path; unknown paths fail like a 404. */
function fakeFetcher(pages) {
  const calls = [];
  return {
    calls,
    async getHtml(path) {
      calls.push(path);
      const page = typeof pages === 'function' ? pages(path) : pages[path];
      if (page instanceof Error) throw page;
      if (page === undefined) throw new Error(`HTTP 404 for ${path}`);
      return page;
    },
  };
}

/** Repo double recording calls; draws.upsertMany answers with the real repo's result shape. */
function fakeRepos({ history = [], upsertResult } = {}) {
  const calls = { lotteriesUpsert: [], drawsUpsert: [], synced: [], jobStatus: [], audit: [] };
  return {
    calls,
    lotteries: {
      async upsertMany(list, options) {
        calls.lotteriesUpsert.push({ list, options });
        return { upserted: list.length, deactivated: 0 };
      },
      async listForHistory() {
        return history;
      },
      async markHistorySynced(slug) {
        calls.synced.push(slug);
      },
    },
    draws: {
      async upsertMany(draws) {
        calls.drawsUpsert.push(draws);
        return upsertResult ? upsertResult(draws) : { inserted: draws.length, updated: 0, unchanged: 0 };
      },
    },
    jobStatus: {
      async record(job, entry) {
        calls.jobStatus.push({ job, ...entry });
      },
    },
    audit: {
      async record(entry) {
        calls.audit.push(entry);
      },
    },
  };
}

const backwardHtml = (slug, page, total, drawCount = 2) =>
  makeKitHtml(
    { list: [] },
    {
      result: Array.from({ length: drawCount }, (_, i) =>
        rawDraw({ lottosName: slug, lottosDate: new Date(Date.UTC(2026, 11, 28 - (page - 1) * 30 - i, 17)).toISOString() }),
      ),
      all: total,
      page,
      post: { id: 1, type: 'official', fn: slug, en: slug, th: 'ทดสอบ', link: 'https://x.example/', flag: 'thailand', time: '16:00', status: true },
      isSystemDown: false,
    },
  );

describe('poll-latest', () => {
  test('stores today\'s draws and syncs the lottery list on the first run', async () => {
    const repos = fakeRepos();
    const poll = createPollLatest({ fetcher: fakeFetcher({ '/result': fixture('result-index.html') }), repos, log: silentLog });
    const stats = await poll();
    assert.deepEqual(stats, { draws: 2, inserted: 2, updated: 0, unchanged: 0, corrected: 0, conflicts: 0, skipped: 1, lotteriesSynced: true });
    assert.deepEqual(repos.calls.drawsUpsert[0].map((d) => d.slug), ['dji', 'laosvip']);
    assert.equal(repos.calls.lotteriesUpsert.length, 1);
    assert.deepEqual(repos.calls.lotteriesUpsert[0].list.map((l) => l.slug), ['goverment', 'dji', 'laosvip']);
    assert.deepEqual(repos.calls.lotteriesUpsert[0].options, { deactivateMissing: true });
  });

  test('does not rewrite an unchanged lottery list on later runs', async () => {
    const repos = fakeRepos();
    const poll = createPollLatest({ fetcher: fakeFetcher({ '/result': fixture('result-index.html') }), repos, log: silentLog });
    await poll();
    const second = await poll();
    assert.equal(second.lotteriesSynced, false);
    assert.equal(repos.calls.lotteriesUpsert.length, 1);
    assert.equal(repos.calls.drawsUpsert.length, 2);
  });

  test('a source that reports isSystemDown writes nothing', async () => {
    const repos = fakeRepos();
    const poll = createPollLatest({ fetcher: fakeFetcher({ '/result': fixture('system-down.html') }), repos, log: silentLog });
    await assert.rejects(poll(), SourceDownError);
    assert.equal(repos.calls.lotteriesUpsert.length + repos.calls.drawsUpsert.length, 0);
  });

  test('a changed/blocked page (no kit data) fails loudly and writes nothing', async () => {
    const repos = fakeRepos();
    const poll = createPollLatest({ fetcher: fakeFetcher({ '/result': '<html>Attention Required! | Cloudflare</html>' }), repos, log: silentLog });
    await assert.rejects(poll(), KitDataNotFoundError);
    assert.equal(repos.calls.lotteriesUpsert.length + repos.calls.drawsUpsert.length, 0);
  });
});

describe('corrections from the source', () => {
  const corrected = {
    inserted: 0, updated: 1, unchanged: 1, conflicts: 1,
    corrections: [{ slug: 'dji', drawDate: '2026-12-29', from: { top: '594', bottom: '98' }, to: { top: '595', bottom: '98' } }],
    newConflicts: [{ slug: 'laosvip', drawDate: '2026-12-29', locked: { top: '83120', bottom: '31' }, source: { top: '83121', bottom: '31' } }],
  };

  test('poll-latest writes every correction and new conflict to the change log', async () => {
    const repos = fakeRepos({ upsertResult: () => corrected });
    const stats = await createPollLatest({ fetcher: fakeFetcher({ '/result': fixture('result-index.html') }), repos, log: silentLog })();
    assert.equal(stats.corrected, 1);
    assert.equal(stats.conflicts, 1);
    assert.deepEqual(repos.calls.audit.map((e) => [e.action, e.target, e.actor ?? null]), [
      ['draw.corrected', 'dji 2026-12-29', null],
      ['draw.conflict', 'laosvip 2026-12-29', null],
    ]);
    assert.deepEqual(repos.calls.audit[0].details, { from: { top: '594', bottom: '98' }, to: { top: '595', bottom: '98' } });
  });

  test('sync-history writes corrections it finds in older draws too', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml('dji', Number(path.split('=')[1]), 2));
    const repos = fakeRepos({ history: [{ slug: 'dji', historySyncedAt: null }], upsertResult: () => corrected });
    const stats = await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })();
    assert.equal(stats.corrected, 1);
    assert.deepEqual(repos.calls.audit.map((e) => e.action), ['draw.corrected', 'draw.conflict']);
  });
});

describe('sync-history', () => {
  test('walks every page of a never-synced lottery, then marks it synced', async () => {
    const fetcher = fakeFetcher((path) => {
      const m = path.match(/^\/backward\/goverment\?page=(\d+)$/);
      return m ? backwardHtml('goverment', Number(m[1]), 65) : undefined;
    });
    const repos = fakeRepos({ history: [{ slug: 'goverment', historySyncedAt: null }] });
    const stats = await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })();
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1', '/backward/goverment?page=2', '/backward/goverment?page=3']);
    assert.deepEqual(repos.calls.synced, ['goverment']);
    assert.deepEqual(stats, { lotteries: 1, pages: 3, inserted: 6, updated: 0, corrected: 0, errors: [] });
  });

  test('an already-synced lottery stops at the first page that changes nothing', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml('goverment', Number(path.split('=')[1]), 65));
    const repos = fakeRepos({
      history: [{ slug: 'goverment', historySyncedAt: new Date('2026-12-01T00:00:00Z') }],
      upsertResult: (draws) => ({ inserted: 0, updated: 0, unchanged: draws.length }),
    });
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })();
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1']);
    assert.deepEqual(repos.calls.synced, []);
  });

  test('an already-synced lottery keeps paging while pages still bring new draws', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml('goverment', Number(path.split('=')[1]), 65));
    let call = 0;
    const repos = fakeRepos({
      history: [{ slug: 'goverment', historySyncedAt: new Date('2026-12-01T00:00:00Z') }],
      upsertResult: (draws) => (++call === 1 ? { inserted: 2, updated: 0, unchanged: 0 } : { inserted: 0, updated: 0, unchanged: draws.length }),
    });
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })();
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1', '/backward/goverment?page=2']);
  });

  test('one failing lottery is reported and the rest still sync', async () => {
    const fetcher = fakeFetcher((path) => (path.startsWith('/backward/broken') ? new Error('HTTP 500') : backwardHtml('ok', 1, 2)));
    const repos = fakeRepos({ history: [{ slug: 'broken', historySyncedAt: null }, { slug: 'ok', historySyncedAt: null }] });
    const stats = await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })();
    assert.deepEqual(stats.errors, [{ slug: 'broken', message: 'HTTP 500' }]);
    assert.deepEqual(repos.calls.synced, ['ok']);
  });

  test('maxPages bounds the walk and leaves the lottery unsynced', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml('goverment', Number(path.split('=')[1]), 65));
    const repos = fakeRepos({ history: [{ slug: 'goverment', historySyncedAt: null }] });
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })({ maxPages: 1 });
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1']);
    assert.deepEqual(repos.calls.synced, []);
  });

  test('slugs limits the run to those lotteries', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml(path.split('/')[2].split('?')[0], 1, 1));
    const repos = fakeRepos({ history: [{ slug: 'a', historySyncedAt: null }, { slug: 'b', historySyncedAt: null }] });
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })({ slugs: ['b'] });
    assert.deepEqual(fetcher.calls, ['/backward/b?page=1']);
  });

  test('onProgress reports each finished lottery with running totals', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml(path.split('/')[2].split('?')[0], 1, 2));
    const repos = fakeRepos({ history: [{ slug: 'a', historySyncedAt: null }, { slug: 'b', historySyncedAt: null }] });
    const progress = [];
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })({ onProgress: (p) => progress.push(p) });
    assert.deepEqual(progress, [
      { slug: 'a', done: 1, total: 2, pages: 1, inserted: 2, error: null },
      { slug: 'b', done: 2, total: 2, pages: 2, inserted: 4, error: null },
    ]);
  });

  test('a block from the source stops the whole run: no request for the remaining lotteries', async () => {
    const blocked = new SourceBlockedError({ status: 429, url: '/backward/a?page=1', reason: 'rate_limited', until: 0 });
    const fetcher = fakeFetcher((path) => (path.startsWith('/backward/a') ? blocked : backwardHtml('b', 1, 1)));
    const repos = fakeRepos({ history: [{ slug: 'a', historySyncedAt: null }, { slug: 'b', historySyncedAt: null }] });
    await assert.rejects(createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })(), SourceBlockedError);
    assert.deepEqual(fetcher.calls, ['/backward/a?page=1']);
  });

  test('pauses a random 2–8 s between lotteries, so the hourly check is spread out', async () => {
    const sleeps = [];
    const fetcher = fakeFetcher((path) => backwardHtml(path.split('/')[2].split('?')[0], 1, 1));
    const repos = fakeRepos({ history: ['a', 'b', 'c'].map((slug) => ({ slug, historySyncedAt: null })) });
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: async (ms) => sleeps.push(ms), random: () => 0.5 })();
    assert.deepEqual(sleeps, [5000, 5000], 'between lotteries only');
  });

  test('gentle (after a push-back) triples the pause between lotteries', async () => {
    const sleeps = [];
    const fetcher = fakeFetcher((path) => backwardHtml(path.split('/')[2].split('?')[0], 1, 1));
    const repos = fakeRepos({ history: ['a', 'b'].map((slug) => ({ slug, historySyncedAt: null })) });
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: async (ms) => sleeps.push(ms), random: () => 0.5 })({ gentle: true });
    assert.deepEqual(sleeps, [15000]);
  });

  test('an aborted signal stops before the next request', async () => {
    const controller = new AbortController();
    const fetcher = fakeFetcher((path) => {
      controller.abort();
      return backwardHtml('goverment', Number(path.split('=')[1]), 65);
    });
    const repos = fakeRepos({ history: [{ slug: 'goverment', historySyncedAt: null }, { slug: 'other', historySyncedAt: null }] });
    await createSyncHistory({ fetcher, repos, log: silentLog, sleep: noSleep })({ signal: controller.signal });
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1']);
  });
});

describe('scheduler', () => {
  function fakeTimers() {
    const pending = [];
    return {
      pending,
      setTimeout(fn, ms) {
        const handle = { fn, ms, cleared: false };
        pending.push(handle);
        return handle;
      },
      clearTimeout(handle) {
        if (handle) handle.cleared = true;
      },
      live: () => pending.filter((h) => !h.cleared && !h.fired).map((h) => h.ms),
      /** Run the oldest live timer for the given delay and wait for its job to finish. */
      async fire(ms) {
        const handle = pending.find((h) => !h.cleared && !h.fired && h.ms === ms);
        assert.ok(handle, `no pending timer with ${ms} ms (live: ${pending.filter((h) => !h.cleared && !h.fired).map((h) => h.ms)})`);
        handle.fired = true;
        await handle.fn();
      },
    };
  }
  const T0 = new Date('2026-12-30T09:00:00.000Z');
  // random: () => 0 → every random wait sits at the low end of its range
  const opts = { pollIntervalMs: 60000, idlePollIntervalMs: 300000, historyIntervalMs: 3600000, heartbeatMs: 60000, random: () => 0, now: () => T0 };
  const okJobs = () => ({ 'poll-latest': async () => ({ inserted: 1 }), 'sync-history': async () => ({ pages: 1 }) });

  test('first poll comes 5–20 s after start (no burst on restart); then when the planner says', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    const scheduler = startScheduler({ jobs: okJobs(), repos, log: silentLog, timers, ...opts, planPoll: async () => ({ mode: 'idle', due: [], delayMs: 123000 }) });
    assert.deepEqual(timers.live().sort((a, b) => a - b), [5000, 60000], 'poll in 5 s, history in 1 min');
    await timers.fire(5000);
    assert.deepEqual(repos.calls.jobStatus.map((e) => [e.job, e.ok]), [['poll-latest', true]]);
    assert.ok(timers.live().includes(123000), 'next poll from the planner');
    await scheduler.stop();
  });

  test('a failed poll is recorded and retried later and later (capped at the idle interval)', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    const jobs = { ...okJobs(), 'poll-latest': async () => { throw new Error('boom'); } };
    const scheduler = startScheduler({ jobs, repos, log: silentLog, timers, ...opts });
    await timers.fire(5000);
    const [entry] = repos.calls.jobStatus;
    assert.deepEqual([entry.job, entry.ok, entry.error], ['poll-latest', false, 'boom']);
    assert.ok(entry.startedAt instanceof Date && entry.finishedAt instanceof Date);
    await timers.fire(120000);
    await timers.fire(240000);
    await timers.fire(300000);
    assert.ok(timers.live().includes(300000), 'never longer than the idle interval');
    await scheduler.stop();
  });

  test('history picks up from its last run across restarts', async () => {
    for (const [lastRunAgoMs, expected] of [[20 * 60000, 25 * 60000], [3 * 3600000, 60000], [null, 60000]]) {
      const timers = fakeTimers();
      const historyLastRunAt = lastRunAgoMs === null ? null : new Date(T0.getTime() - lastRunAgoMs);
      const scheduler = startScheduler({ jobs: okJobs(), repos: fakeRepos(), log: silentLog, timers, ...opts, historyLastRunAt });
      assert.ok(timers.live().includes(expected), `last run ${lastRunAgoMs} ms ago → next in ${expected} ms (live ${timers.live()})`);
      await scheduler.stop();
    }
  });

  test('while the source asks us to pause, nothing runs until the pause is over', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    const fetcherState = () => ({ coolingDownUntil: T0.getTime() + 600000, reason: 'rate_limited', status: 429 });
    const scheduler = startScheduler({ jobs: okJobs(), repos, log: silentLog, timers, ...opts, fetcherState });
    await timers.fire(5000);
    await timers.fire(60000);
    assert.equal(repos.calls.jobStatus.length, 0, 'no job ran');
    assert.equal(timers.live().filter((ms) => ms === 605000).length, 2, 'both jobs wait for the pause to end (+5–60 s)');
    await scheduler.stop();
  });

  test('with a lease only the holder runs jobs; a standby takes over when the lease frees up', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    const states = [];
    let free = false;
    let released = false;
    const lease = { acquire: async (state) => { states.push(state); return free; }, release: async () => { released = true; } };
    const scheduler = startScheduler({ jobs: okJobs(), repos, log: silentLog, timers, ...opts, lease, historyLastRunAt: T0 });
    await timers.fire(0); // heartbeat: someone else holds it
    await timers.fire(5000);
    assert.equal(repos.calls.jobStatus.length, 0, 'standby does not scrape');
    free = true;
    await timers.fire(45000); // next heartbeat: now ours
    await timers.fire(60000); // poll re-check
    assert.deepEqual(repos.calls.jobStatus.map((e) => e.job), ['poll-latest']);
    assert.ok(states.at(-1).poll && 'history' in states.at(-1) && 'source' in states.at(-1), 'the heartbeat publishes what this worker does');
    await scheduler.stop();
    assert.equal(released, true, 'stopping hands the lease back');
  });

  test('after the source pushed back: polls only until 3 succeed over 30 min, then history gently and every ~3 h for a day', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    let t = T0.getTime();
    let pausedUntil = T0.getTime() + 600000;
    const historyCalls = [];
    const jobs = { 'poll-latest': async () => ({ inserted: 0 }), 'sync-history': async (o) => { historyCalls.push(o); return { pages: 1 }; } };
    const scheduler = startScheduler({
      jobs, repos, log: silentLog, timers, ...opts, now: () => new Date(t),
      fetcherState: () => ({ coolingDownUntil: pausedUntil > t ? pausedUntil : null, reason: 'challenge', status: 403, streak: 1 }),
    });
    await timers.fire(5000); // poll: paused
    await timers.fire(60000); // history: paused
    assert.equal(scheduler.snapshot().recovery.okPolls, 0, 'recovery starts with the pause');
    t = pausedUntil + 5000; // the pause is over
    await timers.fire(605000); // poll runs
    await timers.fire(605000); // history wakes but waits: polls first
    assert.deepEqual(historyCalls, [], 'no history right after a pause');
    assert.ok(timers.live().includes(600000), 'history checks again in 10–20 min');
    await timers.fire(60000);
    await timers.fire(60000); // 3 polls ok
    assert.equal(scheduler.snapshot().recovery.okPolls, 3);
    t = pausedUntil + 31 * 60000; // and 30+ min since the pause ended
    await timers.fire(600000);
    assert.equal(historyCalls.length, 1);
    assert.equal(historyCalls[0].gentle, true, 'slower pace between lotteries for a day');
    assert.ok(timers.live().includes(3600000 * 3 * 0.75), 'next history in ~3 h (×3) while recovering');
    await scheduler.stop();
  });

  test('a recovery published before a restart is restored', async () => {
    const timers = fakeTimers();
    const historyCalls = [];
    const jobs = { ...okJobs(), 'sync-history': async (o) => { historyCalls.push(o); return {}; } };
    const recovery = { since: new Date(T0.getTime() - 60000).toISOString(), okPolls: 1, slowUntil: new Date(T0.getTime() + 3600000).toISOString() };
    const scheduler = startScheduler({ jobs, repos: fakeRepos(), log: silentLog, timers, ...opts, recovery });
    assert.deepEqual(scheduler.snapshot().recovery, recovery);
    await timers.fire(60000); // first history check: still recovering
    assert.deepEqual(historyCalls, []);
    await scheduler.stop();
  });

  test('job stats are recorded without error messages (lists become counts)', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    const jobs = { ...okJobs(), 'poll-latest': async () => ({ pages: 2, errors: [{ slug: 'x', message: 'HTTP 404 from https://source.example/backward/x' }] }) };
    const scheduler = startScheduler({ jobs, repos, log: silentLog, timers, ...opts });
    await timers.fire(5000);
    assert.deepEqual(repos.calls.jobStatus[0].stats, { pages: 2, errors: 1 });
    await scheduler.stop();
  });

  test('holding the lease is reported (to start/stop the Telegram reader) and extra state rides the heartbeat', async () => {
    const timers = fakeTimers();
    const changes = [];
    const states = [];
    let free = false;
    const lease = { acquire: async (state) => { states.push(state); return free; }, release: async () => {} };
    const scheduler = startScheduler({
      jobs: okJobs(), repos: fakeRepos(), log: silentLog, timers, ...opts, lease, historyLastRunAt: T0,
      onHeldChange: (held) => changes.push(held), extraState: () => ({ telegram: { connected: true } }),
    });
    await timers.fire(0); // not ours yet: nothing to report
    free = true;
    await timers.fire(45000);
    assert.deepEqual(changes, [true]);
    assert.deepEqual(states.at(-1).telegram, { connected: true });
    free = false;
    await timers.fire(45000);
    assert.deepEqual(changes, [true, false]);
    await scheduler.stop();
  });

  test('without a lease the worker holds it from the start', async () => {
    const changes = [];
    const scheduler = startScheduler({ jobs: okJobs(), repos: fakeRepos(), log: silentLog, timers: fakeTimers(), ...opts, onHeldChange: (h) => changes.push(h) });
    assert.deepEqual(changes, [true]);
    await scheduler.stop();
  });

  test('stop() clears pending timers and nothing is rescheduled afterwards', async () => {
    const timers = fakeTimers();
    let release;
    const jobs = { 'poll-latest': () => new Promise((r) => { release = r; }), 'sync-history': async () => ({}) };
    const scheduler = startScheduler({ jobs, repos: fakeRepos(), log: silentLog, timers, ...opts });
    const firing = timers.fire(5000);
    const stopping = scheduler.stop();
    release({});
    await Promise.all([firing, stopping]);
    assert.deepEqual(timers.live(), [], 'all timers cleared');
    assert.equal(timers.pending.length, 2, 'no new timer after stop');
  });

  test('a job_status write failure is logged, not thrown', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    repos.jobStatus.record = async () => { throw new Error('db down'); };
    const errors = [];
    const log = { ...silentLog, error: (obj, msg) => errors.push(msg) };
    const scheduler = startScheduler({ jobs: okJobs(), repos, log, timers, ...opts });
    await timers.fire(5000);
    assert.equal(errors.length, 1);
    await scheduler.stop();
  });
});
