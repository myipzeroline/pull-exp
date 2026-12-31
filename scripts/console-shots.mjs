// Screenshots of every console page at desktop and phone size, for design review.
// Needs a running server and a console account:
//   SHOT_EMAIL=… SHOT_PASSWORD=… [SHOT_NEW_PASSWORD=…] [BASE=http://localhost:5111] npm run shots
// Use a throwaway account: when 2FA is required the script turns it on (and keeps its recovery codes).
// Writes PNGs to .impeccable/review/ and exits 1 if the page logged errors (CSP violations included).
// The "demo" captures fill corrections, a reading that differs and a busy receiver with made-up data inside the
// browser (requests answered locally): no lottery result is ever changed for the review.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { totpAt } from '../src/lib/security.js';

const BASE = process.env.BASE ?? 'http://localhost:5111';
const OUT = '.impeccable/review';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// a forced first-login password change uses SHOT_NEW_PASSWORD, or a random one printed at the end
const { SHOT_EMAIL: email, SHOT_PASSWORD: password, SHOT_NEW_PASSWORD: newPassword = `Shot-${randomBytes(6).toString('hex')}-1` } = process.env;
if (!email || !password) {
  console.error('Set SHOT_EMAIL and SHOT_PASSWORD (a console account).');
  process.exit(2);
}

const PAGES = [
  ['overview', '#/'],
  ['results', '#/results'],
  ['lotteries', '#/lotteries'],
  ['lottery', '#/lotteries/goverment'],
  ['corrections', '#/corrections'],
  ['keys', '#/keys'],
  ['receiver', '#/receiver'],
  ['users', '#/users'],
  ['logs', '#/logs'],
  ['account', '#/account'],
];
const VIEWPORTS = [
  ['desktop', { width: 1440, height: 900, deviceScaleFactor: 1 }],
  ['mobile', { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
];

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.png')) rmSync(`${OUT}/${f}`);

const errors = [];
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', '--no-default-browser-check'] });
let pass = password;
let totpSecret = null;
let lastStep = -1;
let recoveryCodes = [];

/** A fresh TOTP code (waits for the next 30 s step when this one was already used: codes never repeat). */
async function freshCode() {
  let step = Math.floor(Date.now() / 30000);
  if (step <= lastStep) {
    await new Promise((r) => setTimeout(r, (lastStep + 1) * 30000 - Date.now() + 200));
    step = Math.floor(Date.now() / 30000);
  }
  lastStep = step;
  return totpAt(totpSecret, step);
}

/** Password → (forced password change) → (forced 2FA setup | 2FA code | recovery code) → the console. */
async function signIn(page, vp, { useRecovery = false } = {}) {
  await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('input[name=email]');
  await shot(page, `${vp}-login`);
  await page.type('input[name=email]', email);
  await page.type('input[name=password]', pass);
  await Promise.all([page.waitForNetworkIdle({ idleTime: 300 }), page.click('button[type=submit]')]);
  const step = () => page.waitForSelector('.shell, input[name=next], img.totp-qr, input[name=code]', { timeout: 15000 });
  await step();
  if (await page.$('input[name=next]')) {
    await shot(page, `${vp}-force-password`);
    await page.type('input[name=current]', pass);
    await page.type('input[name=next]', newPassword);
    await page.type('input[name=again]', newPassword);
    await page.click('button[type=submit]');
    pass = newPassword;
    await page.waitForFunction(() => !document.querySelector('input[name=next]'), { timeout: 15000 });
    await step();
  }
  if (await page.$('.auth-card img.totp-qr, .auth-card .steps')) {
    await page.waitForSelector('img.totp-qr');
    await page.waitForFunction(() => document.querySelector('img.totp-qr').complete && document.querySelector('img.totp-qr').naturalWidth > 0);
    await shot(page, `${vp}-force-2fa`, { full: true });
    totpSecret = (await page.$eval('.secret-value code', (c) => c.textContent)).replace(/\s+/g, '');
    await page.type('input[name=code]', await freshCode());
    await page.click('.auth-card button[type=submit]');
    await page.waitForSelector('dialog.modal[open] .codes li');
    recoveryCodes = await page.$$eval('dialog.modal[open] .codes code', (cs) => cs.map((c) => c.textContent));
    if (recoveryCodes.length !== 10) throw new Error(`expected 10 recovery codes, got ${recoveryCodes.length}`);
    await shot(page, `${vp}-recovery-codes`);
    await page.evaluate(() => [...document.querySelectorAll('dialog.modal[open] button')].find((b) => b.textContent.includes('ปิดหน้าต่าง')).click());
    console.log('  ✓ flow: forced 2FA setup → 10 recovery codes shown once');
  } else if (await page.$('input[name=code]')) {
    await shot(page, `${vp}-totp`);
    if (useRecovery && recoveryCodes.length) {
      await page.evaluate(() => [...document.querySelectorAll('.auth-links button')].find((b) => b.textContent.includes('รหัสสำรอง')).click());
      await page.waitForSelector('input[name=code][placeholder="XXXX-XXXX"]');
      await shot(page, `${vp}-totp-recovery`);
      await page.type('input[name=code]', recoveryCodes.shift().toLowerCase());
      await page.click('.auth-card button[type=submit]');
      console.log('  ✓ flow: signed in with a recovery code');
    } else {
      await page.type('input[name=code]', await freshCode());
    }
  }
  await page.waitForSelector('.shell', { timeout: 20000 });
}

// ---------- demo data for the states the real database does not have right now ----------

const DEMO_NOW = Date.now();
const ago = (min) => new Date(DEMO_NOW - min * 60000).toISOString();
const demoRevisions = [
  { id: 6, slug: 'laosuper', name: 'ลาวซูเปอร์', type: 'laos', flag: 'laos', drawDate: '2026-12-31', oldTop: '729', oldBottom: '77', newTop: '07729', newBottom: '77', origin: 'telegram', actorLabel: null, reason: 'เลขเต็มจากโพสต์ Telegram', at: ago(2) },
  { id: 5, slug: 'laosvip', name: 'ลาว VIP', type: 'laos', flag: 'laos', drawDate: '2026-12-31', oldTop: '682', oldBottom: '46', newTop: '04682', newBottom: '46', origin: 'telegram', actorLabel: null, reason: 'เลขเต็มจากโพสต์ Telegram', at: ago(3) },
  { id: 4, slug: 'laoshd', name: 'ลาว HD', type: 'laos', flag: 'laos', drawDate: '2026-12-31', oldTop: '657', oldBottom: '08', newTop: '98657', newBottom: '98', origin: 'telegram', actorLabel: null, reason: 'โพสต์ที่ให้ค่าเดิม อ่านด้วยกฎปัจจุบันแล้วไม่ได้ค่านั้นอีก', at: ago(5) },
  { id: 3, slug: 'goverment', name: 'รัฐบาลไทย', type: 'official', flag: 'thailand', drawDate: '2026-12-16', oldTop: '605213', oldBottom: '01', newTop: '605203', newBottom: '01', origin: 'manual', actorLabel: 'admin@example.com', reason: 'ตรวจกับประกาศกองสลากแล้ว เลขที่อ่านจากรูปผิด', at: ago(12) },
  { id: 2, slug: 'nikkei-morning', name: 'นิเคอิ รอบเช้า', type: 'stock', flag: 'japan', drawDate: '2026-12-30', oldTop: '418', oldBottom: '72', newTop: '418', newBottom: '27', origin: 'manual', actorLabel: 'staff@example.com', reason: 'รูปเบลอ อ่าน 2 ตัวล่างสลับกัน', at: ago(95) },
  { id: 1, slug: 'lao-pattana', name: 'ลาวพัฒนา', type: 'laos', flag: 'laos', drawDate: '2026-12-29', oldTop: '1234', oldBottom: '34', newTop: '4321', newBottom: '21', origin: 'manual', actorLabel: 'admin@example.com', reason: 'ตรวจกับประกาศทางการแล้ว', at: ago(60 * 26) },
];
const json = (data) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

/** Answer some console API requests with demo data (GETs merge into the real answer; changes never reach the server). */
async function demoMode(page) {
  const cookie = (await page.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const real = async (url) => (await fetch(url, { headers: { cookie } })).json();
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    if (req.isInterceptResolutionHandled()) return;
    const url = new URL(req.url());
    const path = url.pathname;
    try {
      if (req.method() === 'POST' && /^\/admin\/api\/draws\/[^/]+\/[^/]+\/override$/.test(path)) return req.respond(json({ ok: true, data: null }));
      if (req.method() !== 'GET' || !path.startsWith('/admin/api/')) return req.continue();
      if (path === '/admin/api/overview') {
        const r = await real(req.url());
        const row = (slug, name, type, typeName, flag, drawTime, number, bottom2) => ({
          slug, name, type, typeName, flag, drawDate: r.data.date, drawTime, number, top3: number.slice(-3), top2: number.slice(-2), bottom2,
          revision: 1, correctedAt: null, updatedAt: ago(5), origin: 'telegram',
        });
        const today = r.data.today.length ? r.data.today : [
          row('hsi-vip-morning', 'ฮั่งเส็ง VIP เช้า', 'vip', 'หวยหุ้นวีไอพี', 'hongkong', '10:35', '484', '80'),
          row('hsi-special-morning', 'ฮั่งเส็งพิเศษ เช้า', 'special', 'หวยหุ้นพิเศษ', 'hongkong', '10:35', '337', '55'),
          row('laopatuxay', 'ลาวประตูชัย', 'laos', 'หวยลาว', 'laos', '05:45', '421', '72'),
        ];
        const telegramMismatches = [{ slug: 'hsindex-st-morning', name: 'หุ้นฮั่งเส็ง ST เช้า', flag: 'hongkong', drawDate: '2026-12-31', postedAt: ago(4), topNumber: '182', bottomNumber: '19', storedTop: '132', storedBottom: '19' }];
        const health = { status: 'ok', lastResultAt: ago(3), lastResultAgeSec: 180 };
        const worker = { holder: 'server-01:4123:a1b2c3', active: true, expiresAt: ago(-3), updatedAt: ago(0.5) };
        const telegram = { configured: true, fillIn: true, state: { configured: true, connected: true, fillIn: true, lastPostAt: ago(1), lastError: null, handled: 41 } };
        const late = (slug, name, flag, drawTime, min) => ({ slug, name, type: 'laos', flag, drawTime, drawDate: r.data.date, dueAt: ago(min), lateMin: min });
        const overdue = {
          items: [late('laotv', 'ลาวทีวี', 'laos', '10:30', 47), late('macaulottovip', 'มาเก๊า VIP', 'china', '15:30', 35),
            ...['ลาวสามัคคี', 'ลาว VIP', 'ลาวสตาร์ VIP', 'ลาวกาชาด', 'ลาวไอยรา', 'ประชาชนลาว'].map((n, i) => late(`demo-${i}`, n, 'laos', '21:30', 120 + i * 15))],
          holidays: [{ type: 'stock', typeName: 'หวยหุ้นปกติ', day: r.data.date, count: 11, due: 13, names: ['นิคเคอิเช้า', 'นิคเคอิบ่าย', 'เกาหลี', 'ไทยเย็น'] }],
        };
        return req.respond(json({ ...r, data: { ...r.data, corrections: demoRevisions, correctionsWeek: 23, today, telegramMismatches, health, worker, telegram, overdue } }));
      }
      if (path === '/admin/api/corrections') return req.respond(json({ ok: true, data: demoRevisions, meta: { page: 1, limit: 50, total: demoRevisions.length, totalPages: 1 } }));
      if (path === '/admin/api/lotteries/goverment/results') {
        const r = await real(req.url());
        const items = r.data.items.map((d, i) => (i === 0
          ? { ...d, number: '605203', top3: '203', top2: '03', revision: 2, locked: true, lockedBy: 'admin@example.com', lockedReason: 'ตรวจกับประกาศกองสลากแล้ว' }
          : i === 2 ? { ...d, locked: true, lockedBy: 'staff@example.com', lockedReason: 'ตรวจแล้วถูกต้อง' } : d));
        return req.respond(json({ ...r, data: { ...r.data, items } }));
      }
      if (/^\/admin\/api\/draws\/goverment\//.test(path)) {
        return req.respond(json({ ok: true, data: {
          drawDate: path.split('/').pop(), number: '605203', bottom2: '01', locked: true, lockedBy: 'admin@example.com', lockedAt: ago(12),
          lockedReason: 'ตรวจกับประกาศกองสลากแล้ว',
          revisions: [demoRevisions[0]],
        } }));
      }
      if (path === '/admin/api/receiver') {
        const r = await real(req.url());
        const worker = { holder: 'server-01:4123:a1b2c3', active: true, expiresAt: ago(-3), updatedAt: ago(0.5) };
        const telegram = {
          configured: true, fillIn: true,
          state: { configured: true, connected: true, fillIn: true, lastPostAt: ago(1), lastError: null, handled: 41 },
          today: { inserted: 34, upgraded: 9, confirmed: 21, read: 0, mismatch: 1, pending: 3, skipped: 1, total: 69, lastPostAt: ago(1) },
          sources: [
            { index: 1, compareOnly: false, today: { inserted: 30, confirmed: 4, mismatch: 1, pending: 3, skipped: 1, total: 39, lastPostAt: ago(2) } },
            { index: 2, compareOnly: false, today: { inserted: 4, upgraded: 9, confirmed: 17, total: 30, lastPostAt: ago(1) } },
          ],
          recent: [
            { source: 2, messageId: 9001, postedAt: ago(1), status: 'upgraded', name: 'ลาวประตูชัย', drawDate: '2026-12-31', topNumber: '72421', bottomNumber: '72' },
            { source: 1, messageId: 6001, postedAt: ago(2), status: 'inserted', name: 'ลาวประตูชัย', drawDate: '2026-12-31', topNumber: '421', bottomNumber: '72' },
            { source: 1, messageId: 6000, postedAt: ago(9), status: 'confirmed', name: 'ฮั่งเส็งพิเศษ เช้า', drawDate: '2026-12-31', topNumber: '337', bottomNumber: '55' },
            { source: 2, messageId: 9000, postedAt: ago(26), status: 'mismatch', name: 'หุ้นฮั่งเส็ง ST เช้า', drawDate: '2026-12-31', topNumber: '182', bottomNumber: '19', storedTop: '132', storedBottom: '19' },
            { source: 1, messageId: 5002, postedAt: ago(33), status: 'pending', name: 'ฮานอย HD', reason: 'ยังไม่ออกผล (การ์ดขึ้น "รอผล")' },
            { source: 1, messageId: 5001, postedAt: ago(40), status: 'skipped', name: null, title: 'AY VIP', reason: 'ชื่อหวยไม่ชัด (อ่านได้ "AY VIP")', read: { top: '239', bottom: '47' } },
          ],
        };
        return req.respond(json({ ...r, data: { health: { status: 'ok', lastResultAt: ago(1), lastResultAgeSec: 60 }, worker, telegram } }));
      }
      return req.continue();
    } catch (err) {
      errors.push(`demo intercept ${path}: ${err.message}`);
      return req.continue();
    }
  });
}

async function settle(page) {
  await page.waitForNetworkIdle({ idleTime: 400, timeout: 15000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.skel'), { timeout: 15000 }).catch(() => {});
}
/** Viewport capture (what a person sees without scrolling); `full` adds a whole-page capture too. */
const shot = async (page, name, { full = false } = {}) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${OUT}/${name}.png` });
  if (full) await page.screenshot({ path: `${OUT}/${name}-full.png`, fullPage: true });
  console.log(`  ✓ ${name}.png${full ? ' (+ full)' : ''}`);
};
const shotScrolled = async (page, name, y) => {
  await page.evaluate((yy) => window.scrollTo(0, yy), y);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`  ✓ ${name}.png (scrolled ${y}px)`);
};

try {
  for (const [vp, viewport] of VIEWPORTS) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport(viewport);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    // the boot check of an existing session answers 401 before sign-in: expected, not a page error
    page.on('console', (m) => {
      if (m.type() === 'error' && !(m.text().includes('401') && m.location()?.url?.endsWith('/admin/api/me'))) errors.push(`[${vp}] console: ${m.text()} ${m.location()?.url ?? ''}`);
    });
    page.on('pageerror', (e) => errors.push(`[${vp}] page: ${e.message}`));

    await signIn(page, vp, { useRecovery: vp === 'mobile' });

    for (const [name, hash] of PAGES) {
      await page.evaluate((hh) => { location.hash = hh; }, hash);
      await page.waitForSelector('.page h1');
      await settle(page);
      await shot(page, `${vp}-${name}`, { full: vp === 'desktop' && ['overview', 'lottery', 'receiver'].includes(name) });
      if (name === 'overview') await page.screenshot({ path: `${OUT}/${vp}.png` }); // the primary surface's first viewport
      if (vp === 'mobile' && ['overview', 'lotteries', 'lottery'].includes(name)) await shotScrolled(page, `${vp}-${name}-scrolled`, 700);
    }

    if (vp === 'desktop' && process.env.SHOT_FLOWS === '1') {
      // the main story end to end: create a key locked to a site, see it once, revoke it; open the 2FA setup
      await page.evaluate(() => { location.hash = '#/keys'; });
      await settle(page);
      await page.click('.page-head .btn.primary');
      await page.waitForSelector('dialog.modal[open] input[name=name]');
      await page.type('dialog.modal input[name=name]', 'e2e ตรวจหน้าจอ');
      await page.type('dialog.modal textarea[name=origins]', 'https://example.com');
      await page.click('dialog.modal button[type=submit]');
      await page.waitForFunction(() => [...document.querySelectorAll('dialog.modal[open] .secret-value code')].some((c) => /^lt_/.test(c.textContent)));
      await shot(page, `${vp}-flow-key-revealed`);
      await page.evaluate(() => [...document.querySelectorAll('dialog.modal[open] button')].find((b) => b.textContent.includes('ปิดหน้าต่าง')).click());
      await settle(page);
      const row = await page.waitForFunction(() => [...document.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes('e2e ตรวจหน้าจอ')));
      if (!(await row.evaluate((tr) => tr.textContent.includes('https://example.com')))) throw new Error('new key row does not show its allowed site');
      await row.evaluate((tr) => [...tr.querySelectorAll('button')].find((b) => b.textContent.trim() === 'ยกเลิก').click());
      await page.waitForSelector('dialog.modal[open]');
      await shot(page, `${vp}-flow-revoke-confirm`);
      await page.evaluate(() => document.querySelector('dialog.modal[open] .btn.danger').click());
      await page.waitForFunction(() => ![...document.querySelectorAll('tbody tr')].some((tr) => tr.textContent.includes('e2e ตรวจหน้าจอ')), { timeout: 10000 });
      console.log('  ✓ flow: key created, shown once, listed with its site, revoked');
    }

    // demo states (made-up data answered inside the browser)
    const demo = await context.newPage();
    await demo.setViewport(viewport);
    await demo.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    demo.on('console', (m) => { if (m.type() === 'error') errors.push(`[${vp} demo] console: ${m.text()}`); });
    demo.on('pageerror', (e) => errors.push(`[${vp} demo] page: ${e.message}`));
    await demo.goto(`${BASE}/admin#/`, { waitUntil: 'networkidle0' });
    await demoMode(demo);
    for (const [name, hash] of [['overview', '#/'], ['corrections', '#/corrections'], ['lottery', '#/lotteries/goverment'], ['receiver', '#/receiver']]) {
      await demo.evaluate((hh) => { location.hash = hh; location.reload(); }, hash);
      await demo.waitForSelector('.page h1');
      await settle(demo);
      await shot(demo, `${vp}-demo-${name}`, { full: vp === 'desktop' || name === 'receiver' });
    }
    // lottery page: open a draw's history inline, then the correction dialogs (answered locally)
    await demo.evaluate(() => { location.hash = '#/lotteries/goverment'; });
    await demo.waitForSelector('tbody tr button[aria-expanded]');
    await settle(demo);
    // the controls a person can see at this size: "ประวัติ" + row buttons on desktop, the row expander on phones
    const openPanel = (narrow) => demo.evaluate((n) => {
      const row = document.querySelector('tbody tr');
      row.querySelector(n ? '.expander' : '.row-actions button[aria-expanded]').click();
    }, narrow);
    const narrow = vp === 'mobile';
    const clickAction = async (index) => {
      if (narrow) {
        await openPanel(true);
        await demo.waitForSelector('tr.hist-row .row.show-sm button');
        await demo.evaluate((i) => document.querySelectorAll('tr.hist-row .row.show-sm button')[i].click(), index);
      } else {
        await demo.evaluate((i) => document.querySelector('tbody tr .row-actions').querySelectorAll('button')[i + 1].click(), index);
      }
    };
    await openPanel(narrow);
    await demo.waitForSelector('tr.hist-row .revs li');
    const panelY = await demo.evaluate(() => Math.max(0, document.querySelector('tr.hist-row').previousElementSibling.getBoundingClientRect().top + window.scrollY - 160));
    await shotScrolled(demo, `${vp}-demo-lottery-history`, panelY);
    if (narrow) await openPanel(true); // close it again
    await clickAction(0);
    await demo.waitForSelector('dialog.modal[open] textarea[name=reason]');
    await demo.type('dialog.modal[open] textarea[name=reason]', 'ตรวจกับประกาศทางการแล้ว');
    await shot(demo, `${vp}-demo-override`);
    await demo.click('dialog.modal[open] button[type=submit]');
    await demo.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('บันทึกผลแล้ว')), { timeout: 10000 });
    await settle(demo);
    // receiver: store a skipped post by picking its lottery (the dialog only; nothing is sent)
    await demo.evaluate(() => { location.hash = '#/receiver'; });
    await demo.waitForSelector('button.assign');
    await settle(demo);
    await demo.evaluate(() => [...document.querySelectorAll('button.assign')].find((b) => b.offsetParent !== null).click());
    await demo.waitForSelector('dialog.modal[open] select[name=slug]');
    await settle(demo);
    await shot(demo, `${vp}-demo-assign`);
    await demo.keyboard.press('Escape');
    console.log('  ✓ demo: corrections, a differing reading, corrected rows, history, the override and assign dialogs, a busy receiver');
    await demo.close();

    if (vp === 'desktop') {
      await page.evaluate(() => { location.hash = '#/keys'; });
      await settle(page);
      await page.evaluate(() => document.querySelectorAll('.notice').forEach((n) => n.remove())); // notices come and go: not under test here
      const create = await page.$('.page-head .btn.primary');
      if (create) {
        await create.click();
        await page.waitForSelector('dialog.modal[open]');
        await page.type('dialog.modal input[name=name]', 'ตัวอย่างชื่อเว็บที่ยาวมากเพื่อทดสอบการตัดบรรทัดของชื่อ key');
        await shot(page, `${vp}-dialog-create-key`);
        await page.keyboard.press('Escape');
      }
    } else {
      await page.evaluate(() => { location.hash = '#/'; });
      await settle(page);
      await page.click('.menu-toggle');
      await page.waitForSelector('dialog.drawer[open]');
      await shot(page, `${vp}-drawer`);
    }
    await context.close();
  }
} finally {
  await browser.close();
}

if (pass !== password) console.log(`\nThe account's password is now: ${pass}`);
if (errors.length) {
  console.error(`\n${errors.length} page error(s):`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exitCode = 1;
} else {
  console.log('\nno console errors');
}
