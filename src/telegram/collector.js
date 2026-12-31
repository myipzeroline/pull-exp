// Result posts from Telegram channels → forwarded into our group → read → checked → (optionally) filled in.
// Several channels check each other: the first reading of a draw is stored, later ones confirm it (or complete a 3-digit
// number with the full one), and a different reading is flagged for the team — never written over.
import { cleanTitle, parseCaption, parseCard } from './card.js';
import { compare, learnBottomRules, learnDateOffsets, matchLottery, toDraw } from './match.js';

const CONTEXT_TTL_MS = 3_600_000; // lotteries, number shapes and date labelling are re-read hourly
const CATCH_UP_WINDOW_MS = 24 * 3_600_000; // every start reads the posts of the last 24 h it never saw (not the whole channel)
const QUIET_AFTER_MS = 30 * 60_000; // backlog posts older than this are read without forwarding them into the group
const CATCH_UP_LIMIT = 500;
const RECHECK_POSTS = 20;
// after a restart, posts of the last 24 h that were not stored are read once more (an update may read them now)
const RETRY_WINDOW_MS = 24 * 3_600_000;

/** "31/12/69" (Buddhist-era short year) from "2026-12-31". */
const shortThaiDate = (ymd) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${String(Number(ymd.slice(0, 4)) + 543).slice(2)}`;
const pair = (top, bottom) => `${top} · ล่าง ${bottom}`;
const DAY_MS = 86_400_000;
const daysApart = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;

/**
 * @param {object} deps
 * @param {{ resolve, onPost, history, latest, since, byIds, download, forward, reply, close }} deps.adapter Telegram (see gram.js);
 *   every post carries the channel it came from (post.channel)
 * @param {{ read(buffer): Promise<{ text: string }> }} deps.reader OCR
 */
export function createTelegramCollector({ adapter, reader, repos, log, config, timers = globalThis, now = () => new Date() }) {
  const channels = config.channels?.length ? config.channels : [config.channel];
  const compareOnly = new Set(config.compareOnly ?? []);
  // what each channel did, by its number (the console never names a channel)
  const sources = channels.map((name, i) => ({ index: i + 1, compareOnly: compareOnly.has(name), lastPostAt: null, handled: 0 }));
  const sourceOf = (channel) => sources[Math.max(0, channels.indexOf(channel))];
  const writes = (channel) => Boolean(config.fillIn) && !compareOnly.has(channel);
  const state = { connected: false, fillIn: Boolean(config.fillIn), lastPostAt: null, lastError: null, handled: 0 };
  const inFlight = new Map(); // "channel:id" → promise (live updates and re-reads can deliver the same post)
  let context = null;
  let interval = null;
  let queue = Promise.resolve();
  let stopping = false;

  async function ctx() {
    if (context && now().getTime() - context.at < CONTEXT_TTL_MS) return context;
    // every lottery: "off" is a flag left by the old source, and those lotteries still draw (14 of the last 14 days, some)
    const lotteries = await repos.lotteries.list();
    const [shapes, times, full] = await Promise.all([repos.draws.shapes(), repos.draws.publishTimes(), repos.draws.recentFull?.() ?? []]);
    context = { at: now().getTime(), lotteries, shapes, offsets: learnDateOffsets(times, lotteries), bottomRules: learnBottomRules(full) };
    return context;
  }

  /** Read one post without side effects: what it says and what that means against our data (also used by tg:check). */
  async function readPost(post) {
    if (!post.hasPhoto) return { outcome: 'skipped', reason: 'ไม่มีรูปผล' };
    const c = await ctx();
    const ocr = await reader.read(await adapter.download(post));
    const card = parseCard(ocr.text);
    const ocrText = ocr.text.trim().slice(0, 2000);
    // a caption ("ผลหวย…ออกแล้ว · งวดวันที่ …") names the lottery better than OCR of the card title can
    const caption = parseCaption(post.caption);
    const m = matchLottery([caption?.name, card.title, ocr.title ? cleanTitle(ocr.title) : null], post.date, c.lotteries);
    const title = caption?.name ?? card.title;
    if (m.reason) return { outcome: 'skipped', reason: m.reason, title, ocrText };
    const lottery = c.lotteries.find((l) => l.slug === m.slug);
    const r = toDraw(card, lottery, c.shapes.get(m.slug), c.offsets.get(m.slug) ?? 0, m.drawAt, c.bottomRules.get(m.slug));
    if (r.reason) return { outcome: r.pending ? 'pending' : 'skipped', reason: r.reason, title, slug: m.slug, name: m.name, ocrText };
    if (caption?.date) {
      if (daysApart(caption.date, r.draw.drawDate) > 1) {
        return { outcome: 'skipped', reason: `วันที่ในโพสต์ (${caption.date}) ไม่ตรงกับเวลาโพสต์`, title, slug: m.slug, name: m.name, ocrText };
      }
      r.draw.drawDate = caption.date; // the channel's own label, e.g. for a draw after midnight
    }
    const stored = await repos.draws.get(r.draw.slug, r.draw.drawDate);
    return { outcome: compare(r.draw, stored), title, slug: m.slug, name: m.name, draw: r.draw, verified: Boolean(r.verified), stored, ocrText };
  }

  function replyText(status, read) {
    const what = read.draw ? `${read.name} งวด ${shortThaiDate(read.draw.drawDate)}: ${pair(read.draw.topNumber, read.draw.bottomNumber)}` : '';
    switch (status) {
      case 'inserted': return `[บันทึกแล้ว] ${what}`;
      case 'upgraded': return `[เติมเลขเต็ม] ${what} (เดิม ${read.stored.topNumber})`;
      case 'corrected': return `[แก้ผลอัตโนมัติ] ${what} (เดิม ${pair(read.stored.topNumber, read.stored.bottomNumber)})`;
      case 'read': return `[อ่านได้ ยังไม่บันทึก] ${what}`;
      case 'confirmed': return `[ตรงกับที่มี] ${what}`;
      case 'mismatch': return `[ไม่ตรง] ${what} แต่ในระบบเป็น ${pair(read.stored.topNumber, read.stored.bottomNumber)} (ไม่ได้แก้ของเดิม)`;
      case 'pending': return `[รอผล] ${read.name}: ${read.reason}`;
      default: return `[ข้าม] ${read.name ? `${read.name}: ` : ''}${read.reason}${!read.name && read.title ? ` (อ่านชื่อได้ "${read.title}")` : ''}`;
    }
  }

  /**
   * `retry`: a post handled before without storing it; it is in the group already, so it is only read again.
   * `backlog`: read at start; one older than 30 min is read quietly (no forward, no reply) — the group gets fresh ones.
   */
  async function process(post, { retry = false, backlog = false } = {}) {
    if (post.fromMember) return; // in a group only the channel itself or its admins count: a member may post anything
    const channel = post.channel ?? channels[0];
    if (!retry && await repos.telegramPosts.has(channel, post.id)) return;
    const quiet = retry || (backlog && now().getTime() - post.date.getTime() > QUIET_AFTER_MS);
    const base = { channel, messageId: post.id, postedAt: post.date };
    let forwardedId = null;
    let read;
    try {
      if (post.hasPhoto && !quiet) forwardedId = await adapter.forward(post).catch((err) => { log.warn({ err: err.message }, 'could not forward a post to the group'); return null; });
      read = await readPost(post);
    } catch (err) {
      read = { outcome: 'skipped', reason: `ผิดพลาด: ${err.message}` };
      log.warn({ post: post.id, err: err.message }, 'could not read a telegram post');
    }
    let status = read.outcome;
    if (status === 'missing') {
      status = writes(channel) ? ((await repos.draws.fillIn(read.draw)) === 'inserted' ? 'inserted' : 'confirmed') : 'read';
    }
    if (status === 'longer') {
      status = writes(channel) ? ((await repos.draws.complete(read.draw)) === 'completed' ? 'upgraded' : 'confirmed') : 'read';
    }
    if (status === 'mismatch' && writes(channel) && await outweighs(read, post)) {
      const done = await repos.draws.correctFromTelegram({
        ...read.draw, expected: { top: read.stored.topNumber, bottom: read.stored.bottomNumber }, reason: read.why,
      });
      if (done === 'corrected') status = 'corrected';
    }
    await repos.telegramPosts.record({
      ...base, status, reason: read.reason ?? null, title: read.title ?? null, lotterySlug: read.slug ?? null,
      drawDate: read.draw?.drawDate ?? null, topNumber: read.draw?.topNumber ?? null, bottomNumber: read.draw?.bottomNumber ?? null,
      ocrText: read.ocrText ?? null, // kept for every post: to see later why a reading came out short or skipped
      storedTop: status === 'mismatch' ? read.stored.topNumber : null, storedBottom: status === 'mismatch' ? read.stored.bottomNumber : null,
    });
    if (forwardedId) await adapter.reply(forwardedId, replyText(status, read)).catch((err) => log.warn({ err: err.message }, 'could not reply in the group'));
    const target = read.draw ? `${read.slug} ${read.draw.drawDate}` : null;
    const read2 = read.draw ? { top: read.draw.topNumber, bottom: read.draw.bottomNumber } : null;
    if (status === 'inserted') {
      log.info({ slug: read.slug, drawDate: read.draw.drawDate }, 'filled in a result read from telegram');
      await repos.audit?.record({ actor: null, action: 'draw.telegram', target, details: { to: read2 } });
    }
    if (status === 'upgraded') {
      log.info({ slug: read.slug, drawDate: read.draw.drawDate }, 'completed a stored 3-digit result with its full number');
      await repos.audit?.record({
        actor: null, action: 'draw.telegram_complete', target,
        details: { from: { top: read.stored.topNumber, bottom: read.stored.bottomNumber }, to: read2 },
      });
    }
    if (status === 'corrected') {
      log.info({ slug: read.slug, drawDate: read.draw.drawDate }, 'corrected a stored telegram result with a better reading');
      await repos.audit?.record({
        actor: null, action: 'draw.telegram_correct', target,
        details: { from: { top: read.stored.topNumber, bottom: read.stored.bottomNumber }, to: read2, reason: read.why },
      });
    }
    if (status === 'mismatch') {
      log.warn({ slug: read.slug, drawDate: read.draw.drawDate }, 'telegram result differs from the stored one');
      await repos.audit?.record({
        actor: null, action: 'draw.telegram_mismatch', target,
        details: { read: read2, stored: { top: read.stored.topNumber, bottom: read.stored.bottomNumber } },
      });
    }
    const source = sourceOf(channel);
    source.handled += 1;
    state.handled += 1;
    if (!source.lastPostAt || post.date > source.lastPostAt) source.lastPostAt = post.date;
    if (!state.lastPostAt || post.date > state.lastPostAt) state.lastPostAt = post.date;
  }

  /**
   * Should this reading replace a different stored Telegram result (never one the team set)? Yes when it is verified by
   * the lottery's 2 ตัวล่าง rule and the stored one is not, or when the post the stored result came from no longer
   * reads that way under today's rules (e.g. an "o" read as 0 by an older rule). Two posts that still disagree: no.
   */
  async function outweighs(read, post) {
    const { stored } = read;
    if (!stored || stored.origin !== 'telegram' || stored.locked) return false;
    const rule = (await ctx()).bottomRules.get(read.slug);
    const storedVerified = Boolean(rule && stored.topNumber.length === rule.len && stored.bottomNumber === stored.topNumber.slice(rule.at, rule.at + 2));
    if (read.verified && !storedVerified) {
      read.why = 'อ่านจากรูปได้ตรงกับกฎ 2 ตัวล่างของหวยนี้ (ค่าเดิมตรวจไม่ได้)';
      return true;
    }
    const origin = await repos.telegramPosts.storedBy?.({ slug: read.slug, drawDate: read.draw.drawDate });
    if (!origin || (origin.channel === (post.channel ?? channels[0]) && origin.messageId === post.id)) return false;
    const [again] = await adapter.byIds(origin.channel, [origin.messageId]).catch(() => []);
    if (!again) return false;
    const reread = await readPost(again).catch(() => null);
    if (reread?.draw && reread.draw.topNumber === stored.topNumber && reread.draw.bottomNumber === stored.bottomNumber) return false;
    read.why = 'โพสต์ที่ให้ค่าเดิม อ่านด้วยกฎปัจจุบันแล้วไม่ได้ค่านั้นอีก';
    return true;
  }

  /** Handle a post once, one at a time, in arrival order. */
  function handle(post, opts) {
    const key = `${post.channel ?? channels[0]}:${post.id}`;
    if (inFlight.has(key)) return inFlight.get(key);
    const run = queue.then(() => process(post, opts)).catch((err) => {
      state.lastError = err.message;
      log.error({ post: post.id, err: err.message }, 'telegram post handling failed');
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, run);
    queue = run;
    return run;
  }

  const handleAll = async (posts, opts) => {
    for (const p of [...posts].sort((a, b) => a.id - b.id)) {
      if (stopping) return; // the rest waits for the next start
      await handle(p, opts);
    }
  };

  const postsSince = async (channel, from) => {
    const out = [];
    for await (const p of adapter.since(channel, from)) out.push(p);
    return out;
  };

  /** Read again, once, what an earlier run could not store (only read while it could not write, or skipped by older rules). */
  async function retryUnstored(channel) {
    const statuses = writes(channel) ? ['read', 'skipped', 'mismatch'] : ['skipped'];
    const since = new Date(now().getTime() - RETRY_WINDOW_MS);
    const ids = await repos.telegramPosts.unstored({ channel, since, statuses });
    // read as 3 digits for a lottery that keeps 5–6: a better reader may now get the full number from the same card
    if (writes(channel) && repos.telegramPosts.shortReadings) {
      const { shapes } = await ctx();
      for (const r of await repos.telegramPosts.shortReadings({ channel, since })) {
        if ((shapes.get(r.slug)?.topLen ?? 3) > 3 && !ids.includes(r.id)) ids.push(r.id);
      }
      ids.sort((a, b) => a - b);
    }
    if (!ids.length) return;
    log.info({ posts: ids.length, source: sourceOf(channel).index }, 'reading again the recent posts that were not stored');
    await handleAll(await adapter.byIds(channel, ids), { retry: true });
  }

  /** After a long downtime everything after the newest handled post, then the last 24 h (what no run has seen yet). */
  async function catchUp(channel) {
    const last = await repos.telegramPosts.lastMessageId(channel);
    if (last !== null) await handleAll(await adapter.history(channel, { minId: last, limit: CATCH_UP_LIMIT }), { backlog: true });
    if (!stopping) await handleAll(await postsSince(channel, new Date(now().getTime() - CATCH_UP_WINDOW_MS)), { backlog: true });
    if (last !== null && !stopping) {
      await retryUnstored(channel).catch((err) => log.warn({ err: err.message }, 'could not read the unstored posts again'));
    }
  }

  return {
    handle,
    readPost,
    /** Connect, catch up on what was missed, then follow live posts (with a periodic re-read as a safety net). */
    async start() {
      await adapter.resolve();
      state.connected = true;
      state.lastError = null;
      adapter.onPost((p) => (stopping ? undefined : handle(p)));
      // a channel it could not open (e.g. a group waiting for approval) is reported; the others still run
      const active = adapter.available ? adapter.available() : channels;
      for (const [i, name] of channels.entries()) sources[i].problem = active.includes(name) ? null : adapter.problems?.[name] ?? 'เปิดช่องไม่ได้';
      for (const channel of active) {
        if (stopping) return;
        await catchUp(channel);
      }
      if (stopping) return;
      interval = timers.setInterval(() => {
        for (const channel of active) {
          adapter.latest(channel, RECHECK_POSTS).then((posts) => handleAll(posts)).catch((err) => {
            state.lastError = err.message;
            log.warn({ err: err.message }, 'telegram re-read failed');
          });
        }
      }, config.pollIntervalSec * 1000);
    },
    async stop() {
      stopping = true;
      if (interval) timers.clearInterval(interval);
      interval = null;
      await queue;
      await adapter.close();
      state.connected = false;
    },
    state: () => ({ ...state, sources: sources.map((x) => ({ ...x })) }),
  };
}
