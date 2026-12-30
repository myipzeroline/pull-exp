import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFetcher } from '../../src/source/fetcher.js';
import { SourceBlockedError, SourceHttpError } from '../../src/source/errors.js';

/** Fake clock: sleep() advances time instead of waiting. */
function fakeClock() {
  const clock = { t: 0, sleeps: [] };
  clock.now = () => clock.t;
  clock.sleep = async (ms) => {
    clock.sleeps.push(ms);
    clock.t += ms;
  };
  return clock;
}

/** fetch double that replays scripted responses and records every call. */
function scriptedFetch(script) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    const step = script[Math.min(calls.length - 1, script.length - 1)];
    if (step instanceof Error) throw step;
    return new Response(step.body ?? '', { status: step.status ?? 200, headers: step.headers ?? {} });
  };
  impl.calls = calls;
  return impl;
}

// random: () => 0 keeps every jittered wait at its minimum, so expectations are exact
const base = { baseUrl: 'https://exphuay.com', userAgent: 'lt-api-bot/1.0', timeoutMs: 15000, retries: 3, random: () => 0 };

test('sends the configured User-Agent and HTML accept headers', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ body: '<html>ok</html>' }]);
  const f = createFetcher({ ...base, minDelayMs: 1500, fetchImpl, sleep: clock.sleep, now: clock.now });
  assert.equal(await f.getHtml('/result'), '<html>ok</html>');
  const { url, options } = fetchImpl.calls[0];
  assert.equal(url, 'https://exphuay.com/result');
  assert.equal(options.headers['user-agent'], 'lt-api-bot/1.0');
  assert.match(options.headers.accept, /text\/html/);
});

test('spaces consecutive requests by at least minDelayMs', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ body: 'a' }, { body: 'b' }]);
  const f = createFetcher({ ...base, minDelayMs: 1500, fetchImpl, sleep: clock.sleep, now: clock.now });
  await f.getHtml('/a');
  await f.getHtml('/b');
  assert.deepEqual(clock.sleeps, [1500]);
});

test('keeps only one request in flight even when called concurrently', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setImmediate(r));
    inFlight -= 1;
    return new Response('x');
  };
  const clock = fakeClock();
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  await Promise.all([f.getHtml('/1'), f.getHtml('/2'), f.getHtml('/3')]);
  assert.equal(maxInFlight, 1);
});

test('retries 5xx with exponential backoff, then returns the body', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ status: 503 }, { status: 503 }, { body: 'recovered' }]);
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  assert.equal(await f.getHtml('/result'), 'recovered');
  assert.deepEqual(clock.sleeps, [1000, 2000]);
  assert.equal(fetchImpl.calls.length, 3);
});

test('spacing between requests is random: from minDelayMs up to twice that', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ body: 'a' }]);
  const f = createFetcher({ ...base, minDelayMs: 1500, random: () => 0.5, fetchImpl, sleep: clock.sleep, now: clock.now });
  await f.getHtml('/a');
  await f.getHtml('/b');
  assert.deepEqual(clock.sleeps, [2250]);
});

test('429 pauses all fetching for at least Retry-After (no retries) and nothing is sent meanwhile', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ status: 429, headers: { 'retry-after': '7200' } }, { body: 'ok' }]);
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  await assert.rejects(f.getHtml('/result'), (err) => err instanceof SourceBlockedError && err.status === 429 && err.reason === 'rate_limited');
  assert.equal(fetchImpl.calls.length, 1, 'a rate limit is never retried on the spot');
  assert.equal(f.state().coolingDownUntil, 7200_000);
  clock.t += 3600_000;
  await assert.rejects(f.getHtml('/result'), (err) => err instanceof SourceBlockedError && err.until === 7200_000);
  assert.equal(fetchImpl.calls.length, 1, 'nothing is sent during the pause');
  clock.t = 7200_000;
  assert.equal(await f.getHtml('/result'), 'ok');
  assert.equal(f.state().coolingDownUntil, null);
});

test('without Retry-After the pause starts at 15 min and doubles while blocks continue (max 6 h); a success resets it', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ status: 403 }, { status: 403 }, { status: 429, headers: { 'retry-after': '999999' } }, { body: 'ok' }, { status: 403 }]);
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  const pauses = [];
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(f.getHtml('/x'), SourceBlockedError);
    pauses.push(f.state().coolingDownUntil - clock.t);
    clock.t = f.state().coolingDownUntil;
  }
  assert.deepEqual(pauses, [15 * 60_000, 30 * 60_000, 6 * 3_600_000]);
  await f.getHtml('/x');
  await assert.rejects(f.getHtml('/x'), SourceBlockedError);
  assert.equal(f.state().coolingDownUntil - clock.t, 15 * 60_000, 'a success resets the streak');
  assert.equal(f.state().reason, 'forbidden');
});

test('a Cloudflare challenge counts as a block: we pause, never try to get around it', async () => {
  for (const step of [{ status: 503, headers: { 'cf-mitigated': 'challenge' } }, { status: 403, body: '<html><title>Just a moment...</title></html>' }]) {
    const clock = fakeClock();
    const fetchImpl = scriptedFetch([step]);
    const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
    await assert.rejects(f.getHtml('/result'), (err) => err instanceof SourceBlockedError && err.reason === 'challenge');
    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(f.state().reason, 'challenge');
  }
});

test('a pause survives a restart: restore() keeps requests off until it ends', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ body: 'ok' }]);
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  f.restore({ coolingDownUntil: 900_000, reason: 'rate_limited', status: 429, streak: 2 });
  await assert.rejects(f.getHtml('/result'), (err) => err instanceof SourceBlockedError && err.until === 900_000);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(f.state().streak, 2);
  clock.t = 900_000;
  assert.equal(await f.getHtml('/result'), 'ok');
  f.restore({ coolingDownUntil: 100, reason: 'x', status: 429, streak: 1 });
  assert.equal(f.state().coolingDownUntil, null, 'an old pause is ignored');
});

test('503 asking to come back much later (Retry-After ≥ 60 s) pauses instead of retrying', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ status: 503, headers: { 'retry-after': '1800' } }]);
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  await assert.rejects(f.getHtml('/result'), (err) => err instanceof SourceBlockedError && err.reason === 'unavailable');
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(f.state().coolingDownUntil, 1800_000);
});

test('gives up after the configured retries with SourceHttpError', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([{ status: 502 }]);
  const f = createFetcher({ ...base, retries: 2, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  await assert.rejects(f.getHtml('/result'), (err) => err instanceof SourceHttpError && err.status === 502);
  assert.equal(fetchImpl.calls.length, 3, '1 try + 2 retries');
});

test('does not retry other 4xx (e.g. 404, 403)', async () => {
  for (const status of [404, 403]) {
    const clock = fakeClock();
    const fetchImpl = scriptedFetch([{ status }]);
    const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
    await assert.rejects(f.getHtml('/x'), (err) => err instanceof SourceHttpError && err.status === status);
    assert.equal(fetchImpl.calls.length, 1);
  }
});

test('retries network errors', async () => {
  const clock = fakeClock();
  const fetchImpl = scriptedFetch([new TypeError('fetch failed'), { body: 'ok' }]);
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl, sleep: clock.sleep, now: clock.now });
  assert.equal(await f.getHtml('/result'), 'ok');
  assert.deepEqual(clock.sleeps, [1000]);
});

test('aborts a hung request after timeoutMs', async () => {
  const fetchImpl = (url, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const f = createFetcher({ ...base, timeoutMs: 30, retries: 0, minDelayMs: 0, fetchImpl });
  const started = Date.now();
  await assert.rejects(f.getHtml('/slow'));
  assert.ok(Date.now() - started < 2000);
});

test('refuses URLs outside the source origin', async () => {
  const fetchImpl = scriptedFetch([{ body: 'x' }]);
  const f = createFetcher({ ...base, minDelayMs: 0, fetchImpl });
  await assert.rejects(f.getHtml('https://evil.example/x'), /outside/);
  await assert.rejects(f.getHtml('//evil.example/x'), /outside/);
  assert.equal(fetchImpl.calls.length, 0);
});
