import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPollLatest } from '../../src/jobs/poll-latest.js';
import { createSyncHistory } from '../../src/jobs/sync-history.js';
import { startScheduler } from '../../src/jobs/scheduler.js';
import { SourceDownError, KitDataNotFoundError } from '../../src/source/errors.js';
import { makeKitHtml, rawDraw } from '../helpers/kit-html.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const silentLog = { info() {}, warn() {}, error() {}, debug() {} };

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
  const calls = { lotteriesUpsert: [], drawsUpsert: [], synced: [], jobStatus: [] };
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
    assert.deepEqual(stats, { draws: 2, inserted: 2, updated: 0, unchanged: 0, skipped: 1, lotteriesSynced: true });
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

describe('sync-history', () => {
  test('walks every page of a never-synced lottery, then marks it synced', async () => {
    const fetcher = fakeFetcher((path) => {
      const m = path.match(/^\/backward\/goverment\?page=(\d+)$/);
      return m ? backwardHtml('goverment', Number(m[1]), 65) : undefined;
    });
    const repos = fakeRepos({ history: [{ slug: 'goverment', historySyncedAt: null }] });
    const stats = await createSyncHistory({ fetcher, repos, log: silentLog })();
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1', '/backward/goverment?page=2', '/backward/goverment?page=3']);
    assert.deepEqual(repos.calls.synced, ['goverment']);
    assert.deepEqual(stats, { lotteries: 1, pages: 3, inserted: 6, updated: 0, errors: [] });
  });

  test('an already-synced lottery stops at the first page that changes nothing', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml('goverment', Number(path.split('=')[1]), 65));
    const repos = fakeRepos({
      history: [{ slug: 'goverment', historySyncedAt: new Date('2026-12-01T00:00:00Z') }],
      upsertResult: (draws) => ({ inserted: 0, updated: 0, unchanged: draws.length }),
    });
    await createSyncHistory({ fetcher, repos, log: silentLog })();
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
    await createSyncHistory({ fetcher, repos, log: silentLog })();
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1', '/backward/goverment?page=2']);
  });

  test('one failing lottery is reported and the rest still sync', async () => {
    const fetcher = fakeFetcher((path) => (path.startsWith('/backward/broken') ? new Error('HTTP 500') : backwardHtml('ok', 1, 2)));
    const repos = fakeRepos({ history: [{ slug: 'broken', historySyncedAt: null }, { slug: 'ok', historySyncedAt: null }] });
    const stats = await createSyncHistory({ fetcher, repos, log: silentLog })();
    assert.deepEqual(stats.errors, [{ slug: 'broken', message: 'HTTP 500' }]);
    assert.deepEqual(repos.calls.synced, ['ok']);
  });

  test('maxPages bounds the walk and leaves the lottery unsynced', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml('goverment', Number(path.split('=')[1]), 65));
    const repos = fakeRepos({ history: [{ slug: 'goverment', historySyncedAt: null }] });
    await createSyncHistory({ fetcher, repos, log: silentLog })({ maxPages: 1 });
    assert.deepEqual(fetcher.calls, ['/backward/goverment?page=1']);
    assert.deepEqual(repos.calls.synced, []);
  });

  test('slugs limits the run to those lotteries', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml(path.split('/')[2].split('?')[0], 1, 1));
    const repos = fakeRepos({ history: [{ slug: 'a', historySyncedAt: null }, { slug: 'b', historySyncedAt: null }] });
    await createSyncHistory({ fetcher, repos, log: silentLog })({ slugs: ['b'] });
    assert.deepEqual(fetcher.calls, ['/backward/b?page=1']);
  });

  test('onProgress reports each finished lottery with running totals', async () => {
    const fetcher = fakeFetcher((path) => backwardHtml(path.split('/')[2].split('?')[0], 1, 2));
    const repos = fakeRepos({ history: [{ slug: 'a', historySyncedAt: null }, { slug: 'b', historySyncedAt: null }] });
    const progress = [];
    await createSyncHistory({ fetcher, repos, log: silentLog })({ onProgress: (p) => progress.push(p) });
    assert.deepEqual(progress, [
      { slug: 'a', done: 1, total: 2, pages: 1, inserted: 2, error: null },
      { slug: 'b', done: 2, total: 2, pages: 2, inserted: 4, error: null },
    ]);
  });

  test('an aborted signal stops before the next request', async () => {
    const controller = new AbortController();
    const fetcher = fakeFetcher((path) => {
      controller.abort();
      return backwardHtml('goverment', Number(path.split('=')[1]), 65);
    });
    const repos = fakeRepos({ history: [{ slug: 'goverment', historySyncedAt: null }, { slug: 'other', historySyncedAt: null }] });
    await createSyncHistory({ fetcher, repos, log: silentLog })({ signal: controller.signal });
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
      /** Run the oldest live timer for the given delay and wait for its job to finish. */
      async fire(ms) {
        const handle = pending.find((h) => !h.cleared && !h.fired && h.ms === ms);
        assert.ok(handle, `no pending timer with ${ms} ms`);
        handle.fired = true;
        await handle.fn();
      },
    };
  }
  const opts = { pollIntervalMs: 60000, historyIntervalMs: 21600000, historyInitialDelayMs: 30000 };

  test('records a failed poll in job_status and schedules the next poll', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    const jobs = { 'poll-latest': async () => { throw new Error('boom'); }, 'sync-history': async () => ({}) };
    const scheduler = startScheduler({ jobs, repos, log: silentLog, timers, ...opts });
    await timers.fire(0);
    const [entry] = repos.calls.jobStatus;
    assert.equal(entry.job, 'poll-latest');
    assert.equal(entry.ok, false);
    assert.equal(entry.error, 'boom');
    assert.ok(entry.startedAt instanceof Date && entry.finishedAt instanceof Date);
    assert.ok(timers.pending.some((h) => h.ms === 60000 && !h.fired), 'next poll scheduled');
    await scheduler.stop();
  });

  test('records successful runs with their stats; history starts after its initial delay', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    const jobs = { 'poll-latest': async () => ({ inserted: 3 }), 'sync-history': async () => ({ pages: 9 }) };
    const scheduler = startScheduler({ jobs, repos, log: silentLog, timers, ...opts });
    await timers.fire(30000);
    await timers.fire(0);
    assert.deepEqual(
      repos.calls.jobStatus.map((e) => [e.job, e.ok, e.stats]),
      [['sync-history', true, { pages: 9 }], ['poll-latest', true, { inserted: 3 }]],
    );
    await scheduler.stop();
  });

  test('stop() clears pending timers and nothing is rescheduled afterwards', async () => {
    const timers = fakeTimers();
    let release;
    const jobs = { 'poll-latest': () => new Promise((r) => { release = r; }), 'sync-history': async () => ({}) };
    const scheduler = startScheduler({ jobs, repos: fakeRepos(), log: silentLog, timers, ...opts });
    const firing = timers.fire(0);
    const stopping = scheduler.stop();
    release({});
    await Promise.all([firing, stopping]);
    assert.ok(timers.pending.every((h) => h.cleared || h.fired), 'all timers cleared');
    assert.equal(timers.pending.length, 2, 'no new timer after stop');
  });

  test('a job_status write failure is logged, not thrown', async () => {
    const timers = fakeTimers();
    const repos = fakeRepos();
    repos.jobStatus.record = async () => { throw new Error('db down'); };
    const errors = [];
    const log = { ...silentLog, error: (obj, msg) => errors.push(msg) };
    const scheduler = startScheduler({ jobs: { 'poll-latest': async () => ({}), 'sync-history': async () => ({}) }, repos, log, timers, ...opts });
    await timers.fire(0);
    assert.equal(errors.length, 1);
    await scheduler.stop();
  });
});
