import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker } from '../../src/jobs/worker.js';

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(fn, ms) { const h = { fn, ms, cleared: false }; pending.push(h); return h; },
    clearTimeout(h) { if (h) h.cleared = true; },
    live: () => pending.filter((h) => !h.cleared && !h.fired).map((h) => h.ms),
    async fire(ms) {
      const h = pending.find((x) => !x.cleared && !x.fired && x.ms === ms);
      assert.ok(h, `no pending timer with ${ms} ms (live: ${pending.filter((x) => !x.cleared && !x.fired).map((x) => x.ms)})`);
      h.fired = true;
      await h.fn();
    },
  };
}
const opts = { heartbeatMs: 60000, random: () => 0, log: silentLog };

test('only the lease holder runs the reader: holding it is reported, what it does rides the heartbeat, stop hands it back', async () => {
  const timers = fakeTimers();
  const changes = [];
  const states = [];
  let free = false;
  let released = false;
  const lease = { acquire: async (state) => { states.push(state); return free; }, release: async () => { released = true; } };
  const worker = startWorker({ ...opts, timers, lease, onHeldChange: (h) => changes.push(h), extraState: () => ({ telegram: { connected: true } }) });
  await timers.fire(0); // someone else holds it
  assert.deepEqual(changes, []);
  free = true;
  await timers.fire(45000); // next heartbeat (60 s ±25 %): now ours
  assert.deepEqual(changes, [true]);
  assert.deepEqual(states.at(-1), { telegram: { connected: true } });
  free = false;
  await timers.fire(45000);
  assert.deepEqual(changes, [true, false], 'lost it: the reader stops');
  free = true;
  await timers.fire(45000);
  await worker.stop();
  assert.equal(released, true);
  assert.deepEqual(timers.live(), [], 'nothing scheduled after stop');
});

test('a heartbeat that cannot reach the database means standing by', async () => {
  const timers = fakeTimers();
  const changes = [];
  let fail = false;
  const lease = { acquire: async () => { if (fail) throw new Error('db down'); return true; }, release: async () => {} };
  const worker = startWorker({ ...opts, timers, lease, onHeldChange: (h) => changes.push(h) });
  await timers.fire(0);
  fail = true;
  await timers.fire(45000);
  assert.deepEqual(changes, [true, false]);
  await worker.stop();
});

test('without a lease this process holds it from the start', async () => {
  const changes = [];
  const worker = startWorker({ ...opts, timers: fakeTimers(), onHeldChange: (h) => changes.push(h) });
  assert.deepEqual(changes, [true]);
  await worker.stop();
});
