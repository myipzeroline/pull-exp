import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStatusKeeper } from '../../src/jobs/lottery-status.js';

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(fn, ms) { const h = { fn, ms, cleared: false }; pending.push(h); return h; },
    clearTimeout(h) { if (h) h.cleared = true; },
    live: () => pending.filter((h) => !h.cleared && !h.fired),
    async fireNext() { const h = pending.find((x) => !x.cleared && !x.fired); h.fired = true; await h.fn(); return h.ms; },
  };
}

test('opens lotteries with a recent result and closes those without, at once and then hourly; each change is logged', async () => {
  const timers = fakeTimers();
  const calls = [];
  const audit = [];
  const repos = {
    lotteries: { syncActive: async ({ since }) => { calls.push(since); return calls.length === 1 ? { opened: ['ฮานอยเฉพาะกิจ'], closed: [] } : { opened: [], closed: [] }; } },
    audit: { record: async (e) => { audit.push(e); } },
  };
  const keeper = createStatusKeeper({ repos, log: silentLog, timers, now: () => new Date('2026-12-31T21:00:00+07:00') });
  keeper.start();
  assert.equal(await timers.fireNext(), 0, 'right away');
  assert.deepEqual(calls, ['2026-11-26'], '35 days back (Bangkok dates)');
  assert.deepEqual(audit.map((e) => [e.action, e.details]), [['lottery.auto_status', { opened: ['ฮานอยเฉพาะกิจ'], closed: [] }]]);
  assert.equal(await timers.fireNext(), 3_600_000, 'then every hour');
  assert.equal(audit.length, 1, 'nothing changed: nothing logged');
  keeper.stop();
  assert.deepEqual(timers.live(), []);
});

test('a database error is logged and the next hour tries again', async () => {
  const timers = fakeTimers();
  const repos = { lotteries: { syncActive: async () => { throw new Error('db down'); } }, audit: { record: async () => {} } };
  const keeper = createStatusKeeper({ repos, log: silentLog, timers });
  keeper.start();
  await timers.fireNext();
  assert.equal(timers.live().length, 1);
  keeper.stop();
});
