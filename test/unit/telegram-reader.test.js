import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTelegramReader } from '../../src/telegram/reader.js';

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
const config = { channel: 'chan', fillIn: false, stateFile: 'x', pollIntervalSec: 120 };

function setup({ problem = null, failConnects = 0, failStarts = 0, startGate = null, onCollectorStop = null } = {}) {
  const calls = { connects: 0, collectorStarts: 0, collectorStops: 0, ocrCloses: 0 };
  const pending = [];
  const timers = { setTimeout: (fn, ms) => { const h = { fn, ms }; pending.push(h); return h; }, clearTimeout: (h) => { h.cleared = true; } };
  const deps = {
    telegramProblem: () => problem,
    connectTelegram: async () => { calls.connects += 1; if (calls.connects <= failConnects) throw new Error('network down'); return {}; },
    createGramAdapter: () => ({}),
    readState: () => ({ group: { id: '1', accessHash: '2' } }),
    createCardReader: () => ({ close: async () => { calls.ocrCloses += 1; } }),
    createTelegramCollector: () => ({
      start: async () => {
        calls.collectorStarts += 1;
        if (calls.collectorStarts <= failStarts) throw new Error('channel not found');
        await startGate;
      },
      stop: async () => { calls.collectorStops += 1; onCollectorStop?.(); },
      state: () => ({ connected: true, fillIn: false, lastPostAt: null, lastError: null, handled: 0 }),
    }),
  };
  const reader = createTelegramReader({ config, repos: {}, log: silentLog, timers, deps });
  return { reader, calls, pending };
}

test('not configured: stays off and says why', async () => {
  const { reader, calls } = setup({ problem: 'ยังไม่ได้ตั้ง TG_SOURCE_CHANNEL' });
  await reader.start();
  assert.equal(calls.connects, 0);
  assert.deepEqual(reader.state(), { configured: false, connected: false, problem: 'ยังไม่ได้ตั้ง TG_SOURCE_CHANNEL' });
});

test('start connects once and runs the collector; stop shuts it and the OCR down', async () => {
  const { reader, calls } = setup();
  await reader.start();
  await reader.start(); // already wanted: no second connection
  assert.deepEqual([calls.connects, calls.collectorStarts], [1, 1]);
  assert.equal(reader.state().connected, true);
  await reader.stop();
  assert.deepEqual([calls.collectorStops, calls.ocrCloses], [1, 1]);
  assert.equal(reader.state().connected, false);
});

test('a failed connection is reported and retried in 10 minutes', async () => {
  const { reader, calls, pending } = setup({ failConnects: 1 });
  await reader.start();
  assert.equal(reader.state().lastError, 'network down');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].ms, 600000);
  await pending[0].fn();
  assert.deepEqual([calls.connects, calls.collectorStarts], [2, 1]);
  assert.equal(reader.state().connected, true);
  await reader.stop();
});

test('losing the lease cancels a pending retry', async () => {
  const { reader, pending } = setup({ failConnects: 5 });
  await reader.start();
  await reader.stop();
  assert.equal(pending[0].cleared, true);
});

test('while the collector is still reading the backlog, the reader already reports it connected', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { reader } = setup({ startGate: gate });
  const started = reader.start();
  await new Promise((r) => setImmediate(r)); // connect() has reached the collector's start
  assert.equal(reader.state().connected, true, 'reading the backlog can take minutes');
  release();
  await started;
  await reader.stop();
});

test('a collector that fails to start is closed (its Telegram client too) before the retry', async () => {
  const { reader, calls, pending } = setup({ failStarts: 1 });
  await reader.start();
  assert.deepEqual([reader.state().connected, reader.state().lastError], [false, 'channel not found']);
  assert.equal(calls.collectorStops, 1, 'no client is left connected');
  assert.equal(pending.length, 1);
  await reader.stop();
});

test('losing the lease while the backlog is read stops the collector at once (no waiting on it, no hang)', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { reader, calls } = setup({ startGate: gate, onCollectorStop: () => release() }); // like the real one: stopping ends its start
  const started = reader.start();
  await new Promise((r) => setImmediate(r));
  let timer;
  const hung = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('stop hung')), 500); });
  await Promise.race([reader.stop(), hung]).finally(() => clearTimeout(timer));
  await started;
  assert.equal(calls.collectorStops, 1);
  assert.deepEqual([reader.state().connected, reader.state().lastError], [false, null], 'a requested stop is not an error');
});
