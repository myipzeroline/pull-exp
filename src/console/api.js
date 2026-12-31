import QRCode from 'qrcode';
import { ApiError } from '../api/errors.js';
import { drawToJson, lotteryToJson, resultToJson, typeName } from '../api/serializers.js';
import { isValidDateString, todayBangkok } from '../lib/time.js';
import { safeEqual } from '../lib/security.js';
import { WORKER_LEASE } from '../db/leases-repo.js';
import { freshness } from '../lib/freshness.js';
import { SLUG_PATTERN } from '../api/schemas.js';
import { parseCard } from '../telegram/card.js';
import { learnDateOffsets } from '../telegram/match.js';
import { expectedWeekdays, overdueDraws, shiftDate } from '../lib/overdue.js';

const LOGIN_PER_MIN = 10;
const PREFIX = '/admin/api';

const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } };
const slugParams = { type: 'object', required: ['slug'], properties: { slug: { type: 'string', pattern: SLUG_PATTERN } } };
const pageQuery = (maxLimit = 100, defLimit = 30) => ({
  type: 'object',
  properties: { page: { type: 'integer', minimum: 1, maximum: 100000, default: 1 }, limit: { type: 'integer', minimum: 1, maximum: maxLimit, default: defLimit } },
});
const body = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const drawParams = {
  type: 'object',
  required: ['slug', 'date'],
  properties: { slug: { type: 'string', pattern: SLUG_PATTERN }, date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
};
const reasonField = { type: 'string', minLength: 3, maxLength: 500 };
const RECENT_CORRECTION_DAYS = 7;
const origins = { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 300 } };
const rpm = { type: ['integer', 'null'], minimum: 1, maximum: 100000 };

/** A draw with where it came from (console only: 'source' = stored before Telegram | 'telegram' | 'manual'). */
const withOrigin = (json, d) => ({ ...json, origin: d.origin ?? 'source' });

/** A draw as the console shows it: the public fields plus who corrected it and why. */
const drawDetailJson = (d) => ({
  ...drawToJson(d),
  origin: d.origin ?? 'source',
  locked: Boolean(d.locked),
  lockedAt: d.lockedAt ?? null,
  lockedBy: d.lockedBy ?? null,
  lockedReason: d.lockedReason ?? null,
});

const revisionToJson = (r) => ({
  id: Number(r.id), slug: r.slug, name: r.nameTh, type: r.type, flag: r.flag ?? null, drawDate: r.drawDate,
  oldTop: r.oldTop, oldBottom: r.oldBottom, newTop: r.newTop, newBottom: r.newBottom,
  origin: r.origin, actorLabel: r.actorLabel ?? null, reason: r.reason ?? null, at: r.at,
});

const keyToJson = (k) => ({
  id: k.id, name: k.name, prefix: k.prefix, allowedOrigins: k.allowedOrigins, rateLimitPerMin: k.rateLimitPerMin,
  isActive: k.isActive, requestCount: k.requestCount, lastUsedAt: k.lastUsedAt, createdAt: k.createdAt,
});

/** Host part of a URL or Host header with the default port dropped, for comparing an Origin with this server. */
function hostOf(value, scheme = 'http') {
  try {
    return new URL(value.includes('://') ? value : `${scheme}://${value}`).host;
  } catch {
    return null;
  }
}

/**
 * JSON API behind the admin console. Session cookie + CSRF header + same-site Origin on every change,
 * role check on every admin route; the UI only hides what the server already forbids.
 */
export function registerConsoleApi(app, { config, repos, auth, now = () => new Date() }) {
  const secure = config.console.cookieSecure;
  const COOKIE = secure ? '__Host-zl_sid' : 'zl_sid';
  const maxAge = config.console.sessionMaxHours * 3600;

  const readCookie = (req) => {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE.replace(/[-_]/g, (c) => `\\${c}`)}=([^;]+)`).exec(req.headers.cookie ?? '');
    return m ? decodeURIComponent(m[1]) : null;
  };
  const setCookie = (reply, value, age) => reply.header('set-cookie',
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict;${secure ? ' Secure;' : ''} Max-Age=${age}`);

  const isConsole = (req) => req.url.startsWith(`${PREFIX}/`);

  // nothing from the console API is ever cached
  app.addHook('onSend', async (req, reply, payload) => {
    if (isConsole(req)) reply.header('cache-control', 'no-store');
    return payload;
  });

  // every change must come from this site's own page (in addition to SameSite=Strict and the CSRF header)
  app.addHook('onRequest', async (req) => {
    if (!isConsole(req) || req.method === 'GET' || req.method === 'HEAD') return;
    const origin = req.headers.origin;
    if (!origin) return;
    const allowed = [req.headers.host, config.trustProxy ? req.headers['x-forwarded-host'] : null].filter(Boolean).map((h) => hostOf(h));
    if (!allowed.includes(hostOf(origin))) throw new ApiError(403, 'bad_origin', 'คำขอไม่ถูกต้อง (origin) โหลดหน้าใหม่แล้วลองอีกครั้ง');
  });

  const attempts = new Map(); // ip -> { count, resetAt }
  const throttleLogin = (ip) => {
    const t = now().getTime();
    let e = attempts.get(ip);
    if (!e || e.resetAt <= t) {
      if (attempts.size > 10000) for (const [k, v] of attempts) if (v.resetAt <= t) attempts.delete(k);
      e = { count: 0, resetAt: t + 60_000 };
      attempts.set(ip, e);
    }
    e.count += 1;
    if (e.count > LOGIN_PER_MIN) throw new ApiError(429, 'RATE_LIMITED', 'ลองเข้าสู่ระบบบ่อยเกินไป รอ 1 นาทีแล้วลองใหม่');
  };

  /** Session, CSRF on changes, and the forced password change. */
  const session = async (req) => {
    const token = readCookie(req);
    const found = await auth.authenticate(token);
    if (!found) throw new ApiError(401, 'unauthorized', 'กรุณาเข้าสู่ระบบ');
    if (!found.session.mfa_ok) throw new ApiError(401, 'mfa_required', 'กรุณายืนยันรหัส 2FA');
    if (req.method !== 'GET' && req.method !== 'HEAD' && !safeEqual(req.headers['x-csrf-token'], found.session.csrf)) {
      throw new ApiError(403, 'csrf', 'คำขอไม่ถูกต้อง (CSRF) โหลดหน้าใหม่แล้วลองอีกครั้ง');
    }
    if (found.user.must_change_password && !req.routeOptions.config?.allowPasswordChange) {
      throw new ApiError(403, 'password_change_required', 'ต้องเปลี่ยนรหัสผ่านก่อนใช้งาน');
    }
    if (auth.mfaSetupRequired(found.user) && !req.routeOptions.config?.allowMfaSetup) {
      throw new ApiError(403, 'mfa_setup_required', 'บัญชี admin ต้องเปิดใช้ 2FA ก่อนใช้งาน');
    }
    req.user = found.user;
    req.session = found.session;
    req.token = token;
  };
  const admin = async (req) => {
    if (req.user.role !== 'admin') throw new ApiError(403, 'forbidden', 'ทำได้เฉพาะ admin');
  };
  const authed = (...extra) => ({ preHandler: [session, ...extra] });
  // console routes stay out of the public OpenAPI document
  const route = (method, url, opts, handler) => app.route({
    method, url: `${PREFIX}${url}`, ...opts, schema: { ...opts.schema, hide: true }, handler,
  });
  const actor = (req) => ({ id: req.user.id, email: req.user.email });

  const tg = config.telegram;
  const tgNames = tg.channels?.length ? tg.channels : [tg.channel].filter(Boolean); // channel 1, channel 2, …
  const tgConfigured = Boolean(tg.apiId && tg.apiHash && tgNames.length);
  /** Never name a channel: replace every channel's name in what goes to the browser. */
  const unnamed = (value) => {
    let json = JSON.stringify(value);
    for (const name of tgNames) json = json.replaceAll(name, 'channel');
    return JSON.parse(json);
  };
  // what each lottery should have drawn by now: learned from the last 4 weeks, re-learned hourly
  let schedule = null;
  const scheduleNow = async () => {
    if (schedule && now().getTime() - schedule.at < 3_600_000) return schedule;
    const today = todayBangkok(now());
    const [lotteries, counts, times] = await Promise.all([
      repos.lotteries.list(), repos.draws.weekdayCounts({ from: shiftDate(today, -28), to: today }), repos.draws.publishTimes(),
    ]);
    schedule = { at: now().getTime(), lotteries, weekdays: expectedWeekdays(counts), offsets: learnDateOffsets(times, lotteries) };
    return schedule;
  };
  /** Draws past their time (+30 min) with no result yet, and days that look like a stock market holiday. */
  const overdueNow = async () => {
    const s = await scheduleNow();
    const stored = new Set((await repos.draws.storedSince(shiftDate(todayBangkok(now()), -2))).map((r) => `${r.slug}|${r.drawDate}`));
    const { items, holidays } = overdueDraws({ lotteries: s.lotteries, weekdays: s.weekdays, offsets: s.offsets, stored, now: now() });
    return { items, holidays: holidays.map((h) => ({ ...h, typeName: typeName(h.type) })) };
  };

  /** Whether results get stored: the worker's own mode (it may run with another .env), else this server's. */
  const fillInOf = (lease) => lease?.state?.telegram?.fillIn ?? tg.fillIn;
  /** The numbers on a skipped post's card (what OCR read), for the team to store it by hand; null when none. */
  const numbersOn = (ocrText) => {
    const f = parseCard(ocrText ?? '').fields;
    const top = f.full ?? f.first ?? f.top3 ?? null;
    const bottom = f.bottom2 ?? f.last2 ?? null;
    return top || bottom ? { top, bottom } : null;
  };
  /** The Telegram reader: what the worker reports, today's outcomes and the latest posts (never the channel name). */
  const telegramView = async (lease) => {
    const state = lease?.state?.telegram ?? null;
    if (!tgNames.length) return { configured: false, fillIn: fillInOf(lease), state, today: null, recent: [], sources: [] };
    const since = new Date(`${todayBangkok(now())}T00:00:00+07:00`);
    const perChannel = await Promise.all(tgNames.map(async (channel, i) => {
      const [today, recent] = await Promise.all([repos.telegramPosts.summary({ channel, since }), repos.telegramPosts.recent({ channel, limit: 10 })]);
      return { index: i + 1, compareOnly: (tg.compareOnly ?? []).includes(channel), today, recent: recent.map((r) => ({ ...r, source: i + 1 })) };
    }));
    // all channels together, for the day's line
    const today = { total: 0, lastPostAt: null };
    for (const { today: t } of perChannel) {
      for (const [k, v] of Object.entries(t)) if (typeof v === 'number') today[k] = (today[k] ?? 0) + v;
      if (t.lastPostAt && (!today.lastPostAt || new Date(t.lastPostAt) > new Date(today.lastPostAt))) today.lastPostAt = t.lastPostAt;
    }
    const recent = perChannel.flatMap((c) => c.recent)
      .sort((a, b) => new Date(b.postedAt) - new Date(a.postedAt) || b.messageId - a.messageId).slice(0, 10)
      .map(({ channel, ocrText, ...r }) => ({ ...r, read: r.status === 'skipped' ? numbersOn(ocrText) : null }));
    const live = state?.sources ?? [];
    const sources = perChannel.map(({ index, compareOnly, today: t }) => ({ index, compareOnly, today: t, live: live.find((x) => x.index === index) ?? null }));
    return unnamed({ configured: tgConfigured, fillIn: fillInOf(lease), state, today, recent, sources });
  };
  /** Which worker reads Telegram (its heartbeat renews the lease), or null when none ever ran. */
  const workerView = (lease) => (lease
    ? { holder: lease.holder, active: new Date(lease.expiresAt) > now(), expiresAt: lease.expiresAt, updatedAt: lease.updatedAt }
    : null);

  // ---------- sign in / out ----------

  route('POST', '/login', {
    schema: { body: body({ email: { type: 'string', maxLength: 200 }, password: { type: 'string', maxLength: 200 } }, ['email', 'password']) },
  }, async (req, reply) => {
    throttleLogin(req.ip);
    const r = await auth.login({ email: req.body.email, password: req.body.password, ip: req.ip, userAgent: req.headers['user-agent'] });
    setCookie(reply, r.token, maxAge);
    return { ok: true, data: { mfaRequired: r.mfaRequired, user: r.user } };
  });

  route('POST', '/login/totp', { schema: { body: body({ code: { type: 'string', maxLength: 20 } }, ['code']) } }, async (req) => {
    throttleLogin(req.ip);
    await auth.verifyLoginTotp(readCookie(req), req.body.code, req.ip);
    return { ok: true, data: null };
  });

  route('POST', '/logout', {}, async (req, reply) => {
    await auth.logout(readCookie(req));
    setCookie(reply, '', 0);
    return { ok: true, data: null };
  });

  // ---------- my account ----------

  route('GET', '/me', { ...authed(), config: { allowPasswordChange: true, allowMfaSetup: true } }, async (req) => ({
    ok: true,
    data: {
      user: auth.publicUser(req.user),
      csrf: req.session.csrf,
      recoveryCodesLeft: req.user.totp_enabled ? await auth.recoveryCodesLeft(req.user) : 0,
      // the address to put in API examples (PUBLIC_URL), null = the address the console was opened at
      publicUrl: config.publicUrl,
    },
  }));

  route('POST', '/me/password', {
    ...authed(),
    config: { allowPasswordChange: true, allowMfaSetup: true },
    schema: { body: body({ current: { type: 'string', maxLength: 200 }, next: { type: 'string', maxLength: 200 } }, ['current', 'next']) },
  }, async (req) => {
    await auth.changePassword(req.user, req.body.current, req.body.next, { keepSession: req.session.id, ip: req.ip });
    return { ok: true, data: null };
  });

  route('POST', '/me/totp/setup', { ...authed(), config: { allowMfaSetup: true } }, async (req) => {
    const { secret, uri } = await auth.totpSetup(req.user);
    const svg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { ok: true, data: { secret, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` } };
  });

  route('POST', '/me/totp/enable', {
    ...authed(),
    config: { allowMfaSetup: true },
    schema: { body: body({ code: { type: 'string', maxLength: 10 } }, ['code']) },
  }, async (req) => ({ ok: true, data: await auth.totpEnable(req.user, req.body.code, { ip: req.ip }) }));

  route('POST', '/me/recovery-codes', { ...authed(), schema: { body: body({ password: { type: 'string', maxLength: 200 } }, ['password']) } }, async (req) => ({
    ok: true, data: { recoveryCodes: await auth.regenerateRecoveryCodes(req.user, req.body.password, { ip: req.ip }) },
  }));

  route('POST', '/me/totp/disable', { ...authed(), schema: { body: body({ password: { type: 'string', maxLength: 200 } }, ['password']) } }, async (req) => {
    await auth.totpDisable(req.user, req.body.password, { ip: req.ip });
    return { ok: true, data: null };
  });

  // ---------- data ----------

  route('GET', '/overview', authed(), async () => {
    const date = todayBangkok(now());
    const dayAgo = new Date(now().getTime() - 86_400_000);
    const [counts, draws, today, keys, recent, lease, lastResultAt, tgMismatches, overdue] = await Promise.all([
      repos.lotteries.counts(), repos.draws.count(), repos.draws.byDate(date), repos.apiKeys.list(),
      repos.draws.revisions({ page: 1, limit: 20, since: new Date(now().getTime() - RECENT_CORRECTION_DAYS * 86_400_000) }), repos.leases.get(WORKER_LEASE),
      repos.draws.latestResultAt({ since: todayBangkok(dayAgo) }),
      Promise.all(tgNames.map((channel) => repos.telegramPosts.openMismatches({ channel, since: dayAgo })))
        .then((lists) => lists.flat().sort((a, b) => new Date(b.postedAt) - new Date(a.postedAt))),
      overdueNow(),
    ]);
    const fresh = freshness({ lastResultAt, now: now() });
    return {
      ok: true,
      data: {
        date,
        // ok while new results keep arriving (the newest one within 150 min)
        health: { status: fresh.status, lastResultAt, lastResultAgeSec: fresh.lastResultAgeSec },
        worker: workerView(lease),
        telegram: { configured: tgConfigured, fillIn: fillInOf(lease), state: lease?.state?.telegram ?? null },
        counts: {
          lotteries: counts.total, active: counts.active, draws, today: today.length,
          keysActive: keys.filter((k) => k.isActive).length,
          requests: keys.reduce((sum, k) => sum + k.requestCount, 0),
        },
        today: today.map((r) => withOrigin(resultToJson(r), r)),
        telegramMismatches: tgMismatches.map((m) => ({
          slug: m.lotterySlug, name: m.name, flag: m.flag ?? null, drawDate: m.drawDate, postedAt: m.postedAt,
          topNumber: m.topNumber, bottomNumber: m.bottomNumber, storedTop: m.storedTop, storedBottom: m.storedBottom,
        })),
        // the newest changes (for notices) and how many there were in 7 days (for the status line)
        corrections: recent.items.map(revisionToJson),
        correctionsWeek: recent.total,
        overdue,
      },
    };
  });

  route('GET', '/results', {
    ...authed(),
    schema: { querystring: { type: 'object', properties: { date: { type: 'string', maxLength: 10 }, type: { type: 'string', maxLength: 32 } } } },
  }, async (req) => {
    const date = req.query.date ?? todayBangkok(now());
    if (!isValidDateString(date)) throw new ApiError(400, 'INVALID_REQUEST', 'วันที่ไม่ถูกต้อง (YYYY-MM-DD)');
    const rows = await repos.draws.byDate(date, { type: req.query.type });
    return { ok: true, data: { date, results: rows.map((r) => withOrigin(resultToJson(r), r)) } };
  });

  route('GET', '/lotteries', authed(), async () => {
    const rows = await repos.lotteries.listWithStats();
    return {
      ok: true,
      data: rows.map((l) => ({ ...lotteryToJson(l), lastDrawDate: l.lastDrawDate ?? null, draws: l.draws })),
    };
  });

  route('GET', '/lotteries/:slug', { ...authed(), schema: { params: slugParams } }, async (req) => {
    const lottery = await repos.lotteries.get(req.params.slug);
    if (!lottery) throw new ApiError(404, 'not_found', 'ไม่พบหวยนี้');
    const latest = await repos.draws.latestFor(lottery.slug);
    return { ok: true, data: { ...lotteryToJson(lottery), latest: latest ? drawToJson(latest) : null } };
  });

  route('GET', '/lotteries/:slug/results', { ...authed(), schema: { params: slugParams, querystring: pageQuery(100, 30) } }, async (req) => {
    const { page, limit } = req.query;
    const { items, total } = await repos.draws.history(req.params.slug, { page, limit });
    return { ok: true, data: { items: items.map(drawDetailJson), page, limit, total, totalPages: Math.ceil(total / limit) } };
  });

  // ---------- result corrections ----------

  const validDrawDate = (date) => {
    if (!isValidDateString(date)) throw new ApiError(400, 'INVALID_REQUEST', 'วันที่ไม่ถูกต้อง (YYYY-MM-DD)');
    if (date > todayBangkok(now())) throw new ApiError(400, 'INVALID_REQUEST', 'วันที่ยังมาไม่ถึง');
  };
  const reasonOf = (req) => {
    const reason = req.body.reason.trim();
    if (reason.length < 3) throw new ApiError(400, 'INVALID_REQUEST', 'ใส่เหตุผลอย่างน้อย 3 ตัวอักษร');
    return reason;
  };
  const drawDetail = async (slug, date) => {
    const d = await repos.draws.get(slug, date);
    if (!d) return null;
    const { items } = await repos.draws.revisions({ slug, date, page: 1, limit: 100 });
    return { ...drawDetailJson(d), slug, revisions: items.map(revisionToJson) };
  };

  route('GET', '/corrections', {
    ...authed(),
    schema: { querystring: { ...pageQuery(100, 50), properties: { ...pageQuery(100, 50).properties, slug: { type: 'string', pattern: SLUG_PATTERN } } } },
  }, async (req) => {
    const { page, limit, slug } = req.query;
    const { items, total } = await repos.draws.revisions({ slug, page, limit });
    return { ok: true, data: items.map(revisionToJson), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  });

  route('GET', '/draws/:slug/:date', { ...authed(), schema: { params: drawParams } }, async (req) => {
    if (!isValidDateString(req.params.date)) throw new ApiError(400, 'INVALID_REQUEST', 'วันที่ไม่ถูกต้อง (YYYY-MM-DD)');
    const detail = await drawDetail(req.params.slug, req.params.date);
    if (!detail) throw new ApiError(404, 'not_found', 'ไม่พบผลงวดนี้');
    return { ok: true, data: detail };
  });

  // set the right numbers (the old ones and the reason go to the change history); Telegram never overwrites a result
  route('POST', '/draws/:slug/:date/override', {
    ...authed(admin),
    schema: {
      params: drawParams,
      body: body({ top: { type: 'string', pattern: '^\\d{1,16}$' }, bottom: { type: 'string', pattern: '^\\d{1,8}$' }, reason: reasonField }, ['top', 'bottom', 'reason']),
    },
  }, async (req) => {
    const { slug, date } = req.params;
    validDrawDate(date);
    const reason = reasonOf(req);
    if (!(await repos.lotteries.get(slug))) throw new ApiError(404, 'not_found', 'ไม่พบหวยนี้');
    const r = await repos.draws.override(slug, date, { top: req.body.top, bottom: req.body.bottom, reason, actor: actor(req), now: now() });
    await repos.audit.record({
      actor: actor(req), action: r.changed ? 'draw.override' : 'draw.lock', target: `${slug} ${date}`,
      details: { from: r.from, to: r.to, reason }, ip: req.ip,
    });
    return { ok: true, data: await drawDetail(slug, date) };
  });

  route('GET', '/receiver', authed(), async () => {
    const dayAgo = new Date(now().getTime() - 86_400_000);
    const [lease, lastResultAt] = await Promise.all([repos.leases.get(WORKER_LEASE), repos.draws.latestResultAt({ since: todayBangkok(dayAgo) })]);
    const fresh = freshness({ lastResultAt, now: now() });
    return {
      ok: true,
      data: {
        health: { status: fresh.status, lastResultAt, lastResultAgeSec: fresh.lastResultAgeSec },
        worker: workerView(lease),
        telegram: await telegramView(lease),
      },
    };
  });

  // a skipped post (e.g. the name on the card was not readable): an admin picks its lottery and stores the result
  route('POST', '/receiver/posts/:source/:id/assign', {
    ...authed(admin),
    schema: {
      params: {
        type: 'object', required: ['source', 'id'],
        properties: { source: { type: 'integer', minimum: 1, maximum: 20 }, id: { type: 'integer', minimum: 1 } },
      },
      body: body({
        slug: { type: 'string', pattern: SLUG_PATTERN }, date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        top: { type: 'string', pattern: '^\\d{1,16}$' }, bottom: { type: 'string', pattern: '^\\d{1,8}$' }, reason: reasonField,
      }, ['slug', 'date', 'top', 'bottom', 'reason']),
    },
  }, async (req) => {
    const channel = tgNames[req.params.source - 1];
    const post = channel ? await repos.telegramPosts.get(channel, req.params.id) : null;
    if (!post) throw new ApiError(404, 'not_found', 'ไม่พบโพสต์นี้');
    if (!['skipped', 'pending', 'read'].includes(post.status)) throw new ApiError(409, 'post_stored', 'โพสต์นี้บันทึกผลไปแล้ว');
    const { slug, date, top, bottom } = req.body;
    validDrawDate(date);
    const reason = reasonOf(req);
    if (!(await repos.lotteries.get(slug))) throw new ApiError(404, 'not_found', 'ไม่พบหวยนี้');
    if (await repos.draws.get(slug, date)) throw new ApiError(409, 'draw_exists', 'งวดนี้มีผลแล้ว ถ้าผลผิด ให้กด "แก้ผล" ที่หน้าหวยนั้น');
    await repos.draws.override(slug, date, { top, bottom, reason, actor: actor(req), now: now() });
    await repos.telegramPosts.assign({ channel, messageId: post.messageId, slug, drawDate: date, top, bottom, reason: `ทีมเลือกหวยให้ (${req.user.email})` });
    await repos.audit.record({ actor: actor(req), action: 'draw.telegram_assign', target: `${slug} ${date}`, details: { to: { top, bottom }, reason }, ip: req.ip });
    return { ok: true, data: null };
  });

  route('GET', '/types', authed(), async () => {
    const rows = await repos.lotteries.countByType();
    return { ok: true, data: rows.map((r) => ({ type: r.type, name: typeName(r.type), count: r.count })) };
  });

  // ---------- API keys ----------

  route('GET', '/keys', authed(), async () => ({ ok: true, data: (await repos.apiKeys.list()).map(keyToJson) }));

  route('POST', '/keys', {
    ...authed(admin),
    schema: { body: body({ name: { type: 'string', minLength: 1, maxLength: 128 }, allowedOrigins: origins, rateLimitPerMin: rpm }, ['name']) },
  }, async (req) => {
    const name = req.body.name.trim();
    if (!name) throw new ApiError(400, 'INVALID_REQUEST', 'ใส่ชื่อ key');
    const created = await withOriginCheck(() => repos.apiKeys.create({
      name, allowedOrigins: req.body.allowedOrigins ?? [], rateLimitPerMin: req.body.rateLimitPerMin ?? null,
    }));
    await repos.audit.record({ actor: actor(req), action: 'key.create', target: `#${created.id} ${name}`, details: { prefix: created.prefix }, ip: req.ip });
    return { ok: true, data: created };
  });

  route('PATCH', '/keys/:id', {
    ...authed(admin),
    schema: { params: idParams, body: body({ name: { type: 'string', minLength: 1, maxLength: 128 }, allowedOrigins: origins, rateLimitPerMin: rpm }) },
  }, async (req) => {
    const before = await repos.apiKeys.get(req.params.id);
    if (!before) throw new ApiError(404, 'not_found', 'ไม่พบ key นี้');
    await withOriginCheck(() => repos.apiKeys.update(req.params.id, req.body));
    const after = await repos.apiKeys.get(req.params.id);
    const changes = {};
    for (const f of ['name', 'allowedOrigins', 'rateLimitPerMin']) {
      if (JSON.stringify(before[f]) !== JSON.stringify(after[f])) changes[f] = [before[f], after[f]];
    }
    if (Object.keys(changes).length) {
      await repos.audit.record({ actor: actor(req), action: 'key.update', target: `#${after.id} ${after.name}`, details: changes, ip: req.ip });
    }
    return { ok: true, data: keyToJson(after) };
  });

  route('POST', '/keys/:id/revoke', { ...authed(admin), schema: { params: idParams } }, async (req) => {
    const key = await repos.apiKeys.get(req.params.id);
    if (!key || !key.isActive || !(await repos.apiKeys.revoke(req.params.id))) throw new ApiError(404, 'not_found', 'ไม่พบ key ที่ยังใช้งานอยู่');
    await repos.audit.record({ actor: actor(req), action: 'key.revoke', target: `#${key.id} ${key.name}`, ip: req.ip });
    return { ok: true, data: null };
  });

  // ---------- team ----------

  route('GET', '/users', authed(admin), async () => ({ ok: true, data: await auth.listUsers() }));

  route('POST', '/users', {
    ...authed(admin),
    schema: { body: body({ email: { type: 'string', maxLength: 200 }, name: { type: 'string', maxLength: 150 }, role: { type: 'string', enum: ['admin', 'viewer'] } }, ['email', 'name', 'role']) },
  }, async (req) => ({ ok: true, data: await auth.createUser(req.body, actor(req), req.ip) }));

  route('PATCH', '/users/:id', {
    ...authed(admin),
    schema: { params: idParams, body: body({ name: { type: 'string', maxLength: 150 }, role: { type: 'string', enum: ['admin', 'viewer'] }, isActive: { type: 'boolean' } }) },
  }, async (req) => ({ ok: true, data: await auth.updateUser(req.params.id, req.body, actor(req), req.ip) }));

  route('POST', '/users/:id/reset-password', { ...authed(admin), schema: { params: idParams } }, async (req) => ({
    ok: true, data: { password: await auth.resetPassword(req.params.id, actor(req), req.ip) },
  }));

  route('POST', '/users/:id/reset-totp', { ...authed(admin), schema: { params: idParams } }, async (req) => {
    await auth.resetTotp(req.params.id, actor(req), req.ip);
    return { ok: true, data: null };
  });

  // ---------- change log ----------

  route('GET', '/audit', { ...authed(), schema: { querystring: pageQuery(100, 50) } }, async (req) => {
    const { page, limit } = req.query;
    const { items, total } = await repos.audit.list({ page, limit });
    return { ok: true, data: items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  });
}

/** The repository rejects a bad origin with a plain Error; answer it as a 400. */
async function withOriginCheck(fn) {
  try {
    return await fn();
  } catch (err) {
    if (/^Invalid origin/.test(err.message)) throw new ApiError(400, 'invalid_origin', `${err.message.replace(/^Invalid origin/, 'โดเมนไม่ถูกต้อง')}`);
    throw err;
  }
}
