import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPoll, createPollPlanner } from '../../src/jobs/poll-plan.js';

// Bangkok = UTC+7: 16:10 in Bangkok on 2026-12-30 is 09:10Z
const bkk = (hhmm, day = 30) => new Date(`2026-12-${String(day).padStart(2, '0')}T${hhmm}:00+07:00`);
const opts = { hotMs: 60_000, idleMs: 300_000, random: () => 0.5 };

test('polls again in 60–90 s while a lottery is due and its result is not in yet', () => {
  const p = planPoll({ ...opts, schedule: [{ slug: 'a', drawTime: '16:00' }], arrivals: new Map(), now: bkk('16:10') });
  assert.equal(p.mode, 'due');
  assert.deepEqual(p.due, ['a']);
  assert.equal(p.delayMs, 75_000);
});

test('once the result is in, waits until just after the next draw time', () => {
  const schedule = [{ slug: 'a', drawTime: '16:00' }, { slug: 'b', drawTime: '16:13' }];
  const p = planPoll({ ...opts, schedule, arrivals: new Map([['a', bkk('16:04')]]), now: bkk('16:10') });
  assert.equal(p.mode, 'idle');
  assert.equal(p.nextDrawAt.toISOString(), bkk('16:13').toISOString());
  assert.equal(p.delayMs, 3 * 60_000 + 60_000, '3 min to the draw + 30–90 s for the result to appear');
});

test('waits at most the idle interval (±) even when the next draw is far away', () => {
  const p = planPoll({ ...opts, schedule: [{ slug: 'a', drawTime: '20:00' }], arrivals: new Map(), now: bkk('16:10') });
  assert.equal(p.mode, 'idle');
  assert.equal(p.delayMs, 375_000);
});

test('a lottery that publishes nothing is only due for 45 minutes after its draw time', () => {
  const schedule = [{ slug: 'a', drawTime: '16:00' }];
  assert.equal(planPoll({ ...opts, schedule, arrivals: new Map(), now: bkk('16:44') }).mode, 'due');
  assert.equal(planPoll({ ...opts, schedule, arrivals: new Map(), now: bkk('16:46') }).mode, 'idle');
});

test('a result stored up to an hour before the draw time counts as this draw (clock differences)', () => {
  const p = planPoll({ ...opts, schedule: [{ slug: 'a', drawTime: '16:00' }], arrivals: new Map([['a', bkk('15:58')]]), now: bkk('16:05') });
  assert.equal(p.mode, 'idle');
});

test('yesterday\'s result does not count for today\'s draw', () => {
  const p = planPoll({ ...opts, schedule: [{ slug: 'a', drawTime: '16:00' }], arrivals: new Map([['a', bkk('16:03', 29)]]), now: bkk('16:05') });
  assert.equal(p.mode, 'due');
});

test('draw times around midnight', () => {
  const late = planPoll({ ...opts, schedule: [{ slug: 'a', drawTime: '23:50' }], arrivals: new Map(), now: bkk('00:10', 31) });
  assert.equal(late.mode, 'due', 'a 23:50 draw is still due at 00:10');
  const early = planPoll({ ...opts, schedule: [{ slug: 'b', drawTime: '00:15' }], arrivals: new Map(), now: bkk('23:58') });
  assert.equal(early.nextDrawAt.toISOString(), bkk('00:15', 31).toISOString());
});

test('never sooner than hotMs, even right before a draw', () => {
  const p = planPoll({ ...opts, schedule: [{ slug: 'a', drawTime: '16:00' }], arrivals: new Map(), now: new Date(bkk('16:00').getTime() - 70_000) });
  assert.ok(p.delayMs >= 60_000);
});

test('lotteries without a draw time are left to the idle polls', () => {
  const p = planPoll({ ...opts, schedule: [{ slug: 'a', drawTime: null }], arrivals: new Map(), now: bkk('16:10') });
  assert.deepEqual([p.mode, p.nextDrawAt, p.delayMs], ['idle', null, 375_000]);
});

test('createPollPlanner reads active lotteries and the latest arrivals from the repos', async () => {
  const repos = {
    lotteries: { list: async (o) => (o.activeOnly ? [{ slug: 'a', drawTime: '16:00' }] : []) },
    draws: { latestArrivals: async () => new Map() },
  };
  const plan = await createPollPlanner({ repos, ...opts, now: () => bkk('16:10') })();
  assert.equal(plan.mode, 'due');
});
