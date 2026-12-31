// Result posts from a Telegram channel → forwarded into our group → read → checked → (optionally) filled in.
import { cleanTitle, parseCard } from './card.js';
import { compare, learnDateOffsets, matchLottery, toDraw } from './match.js';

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

/**
 * @param {object} deps
 * @param {{ resolve, onPost, history, latest, since, byIds, download, forward, reply, close }} deps.adapter Telegram (see gram.js)
 * @param {{ read(buffer): Promise<{ text: string }> }} deps.reader OCR
 */
export function createTelegramCollector({ adapter, reader, repos, log, config, timers = globalThis, now = () => new Date() }) {
  const channel = config.channel;
  const state = { connected: false, fillIn: Boolean(config.fillIn), lastPostAt: null, lastError: null, handled: 0 };
  const inFlight = new Map(); // message id → promise (live updates and re-reads can deliver the same post)
  let context = null;
  let interval = null;
  let queue = Promise.resolve();
  let stopping = false;

  async function ctx() {
    if (context && now().getTime() - context.at < CONTEXT_TTL_MS) return context;
    const lotteries = await repos.lotteries.list({ activeOnly: true });
    const [shapes, times] = await Promise.all([repos.draws.shapes(), repos.draws.publishTimes()]);
    context = { at: now().getTime(), lotteries, shapes, offsets: learnDateOffsets(times, lotteries) };
    return context;
  }

  /** Read one post without side effects: what it says and what that means against our data (also used by tg:check). */
  async function readPost(post) {
    if (!post.hasPhoto) return { outcome: 'skipped', reason: 'ไม่มีรูปผล' };
    const c = await ctx();
    const ocr = await reader.read(await adapter.download(post));
    const card = parseCard(ocr.text);
    const ocrText = ocr.text.trim().slice(0, 2000);
    const m = matchLottery([card.title, ocr.title ? cleanTitle(ocr.title) : null], post.date, c.lotteries);
    if (m.reason) return { outcome: 'skipped', reason: m.reason, title: card.title, ocrText };
    const lottery = c.lotteries.find((l) => l.slug === m.slug);
    const r = toDraw(card, lottery, c.shapes.get(m.slug), c.offsets.get(m.slug) ?? 0, m.drawAt);
    if (r.reason) return { outcome: r.pending ? 'pending' : 'skipped', reason: r.reason, title: card.title, slug: m.slug, name: m.name, ocrText };
    const stored = await repos.draws.get(r.draw.slug, r.draw.drawDate);
    return { outcome: compare(r.draw, stored), title: card.title, slug: m.slug, name: m.name, draw: r.draw, stored };
  }

  function replyText(status, read) {
    const what = read.draw ? `${read.name} งวด ${shortThaiDate(read.draw.drawDate)}: ${pair(read.draw.topNumber, read.draw.bottomNumber)}` : '';
    switch (status) {
      case 'inserted': return `[บันทึกแล้ว] ${what}`;
      case 'read': return `[อ่านได้ ยังไม่บันทึก] ${what} (เปิดบันทึกด้วย TG_FILL_IN=true)`;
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
      status = config.fillIn ? ((await repos.draws.fillIn(read.draw)) === 'inserted' ? 'inserted' : 'confirmed') : 'read';
    }
    await repos.telegramPosts.record({
      ...base, status, reason: read.reason ?? null, title: read.title ?? null, lotterySlug: read.slug ?? null,
      drawDate: read.draw?.drawDate ?? null, topNumber: read.draw?.topNumber ?? null, bottomNumber: read.draw?.bottomNumber ?? null,
      ocrText: status === 'skipped' ? read.ocrText ?? null : null,
      storedTop: status === 'mismatch' ? read.stored.topNumber : null, storedBottom: status === 'mismatch' ? read.stored.bottomNumber : null,
    });
    if (forwardedId) await adapter.reply(forwardedId, replyText(status, read)).catch((err) => log.warn({ err: err.message }, 'could not reply in the group'));
    const target = read.draw ? `${read.slug} ${read.draw.drawDate}` : null;
    const read2 = read.draw ? { top: read.draw.topNumber, bottom: read.draw.bottomNumber } : null;
    if (status === 'inserted') {
      log.info({ slug: read.slug, drawDate: read.draw.drawDate }, 'filled in a result read from telegram');
      await repos.audit?.record({ actor: null, action: 'draw.telegram', target, details: { to: read2 } });
    }
    if (status === 'mismatch') {
      log.warn({ slug: read.slug, drawDate: read.draw.drawDate }, 'telegram result differs from the stored one');
      await repos.audit?.record({
        actor: null, action: 'draw.telegram_mismatch', target,
        details: { read: read2, stored: { top: read.stored.topNumber, bottom: read.stored.bottomNumber } },
      });
    }
    state.handled += 1;
    if (!state.lastPostAt || post.date > state.lastPostAt) state.lastPostAt = post.date;
  }

  /** Handle a post once, one at a time, in arrival order. */
  function handle(post, opts) {
    if (inFlight.has(post.id)) return inFlight.get(post.id);
    const run = queue.then(() => process(post, opts)).catch((err) => {
      state.lastError = err.message;
      log.error({ post: post.id, err: err.message }, 'telegram post handling failed');
    }).finally(() => inFlight.delete(post.id));
    inFlight.set(post.id, run);
    queue = run;
    return run;
  }

  const handleAll = async (posts, opts) => {
    for (const p of [...posts].sort((a, b) => a.id - b.id)) {
      if (stopping) return; // the rest waits for the next start
      await handle(p, opts);
    }
  };

  const postsSince = async (from) => {
    const out = [];
    for await (const p of adapter.since(from)) out.push(p);
    return out;
  };

  /** Read again, once, what an earlier run could not store (only read while fill-in was off, or skipped by older rules). */
  async function retryUnstored() {
    const statuses = config.fillIn ? ['read', 'skipped'] : ['skipped'];
    const ids = await repos.telegramPosts.unstored({ channel, since: new Date(now().getTime() - RETRY_WINDOW_MS), statuses });
    if (!ids.length) return;
    log.info({ posts: ids.length }, 'reading again the recent posts that were not stored');
    await handleAll(await adapter.byIds(ids), { retry: true });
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
      const last = await repos.telegramPosts.lastMessageId(channel);
      // after a long downtime everything after the newest handled post, then the last 24 h (what no run has seen yet)
      if (last !== null) await handleAll(await adapter.history({ minId: last, limit: CATCH_UP_LIMIT }), { backlog: true });
      if (!stopping) await handleAll(await postsSince(new Date(now().getTime() - CATCH_UP_WINDOW_MS)), { backlog: true });
      if (last !== null && !stopping) {
        await retryUnstored().catch((err) => log.warn({ err: err.message }, 'could not read the unstored posts again'));
      }
      if (stopping) return;
      interval = timers.setInterval(() => {
        adapter.latest(RECHECK_POSTS).then(handleAll).catch((err) => {
          state.lastError = err.message;
          log.warn({ err: err.message }, 'telegram re-read failed');
        });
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
    state: () => ({ ...state }),
  };
}
