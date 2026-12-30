// Screenshots of every console page at desktop and phone size, for design review.
// Needs a running server and a console account:
//   SHOT_EMAIL=… SHOT_PASSWORD=… [SHOT_NEW_PASSWORD=…] [BASE=http://localhost:3000] npm run shots
// Writes PNGs to .impeccable/review/ and exits 1 if the page logged errors (CSP violations included).
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE ?? 'http://localhost:3000';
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
  ['keys', '#/keys'],
  ['scraper', '#/scraper'],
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

    await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('input[name=email]');
    await shot(page, `${vp}-login`);
    await page.type('input[name=email]', email);
    await page.type('input[name=password]', pass);
    await Promise.all([page.waitForNetworkIdle({ idleTime: 300 }), page.click('button[type=submit]')]);
    await page.waitForSelector('.shell, input[name=next]', { timeout: 15000 });
    if (await page.$('input[name=next]')) {
      await shot(page, `${vp}-force-password`);
      await page.type('input[name=current]', pass);
      await page.type('input[name=next]', newPassword);
      await page.type('input[name=again]', newPassword);
      await page.click('button[type=submit]');
      await page.waitForSelector('.shell', { timeout: 15000 });
      pass = newPassword;
    }

    for (const [name, hash] of PAGES) {
      await page.evaluate((hh) => { location.hash = hh; }, hash);
      await page.waitForSelector('.page h1');
      await settle(page);
      await shot(page, `${vp}-${name}`, { full: vp === 'desktop' && ['overview', 'lottery'].includes(name) });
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
      await page.evaluate(() => { location.hash = '#/account'; });
      await settle(page);
      await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('เปิดใช้ 2FA')).click());
      await page.waitForSelector('img.totp-qr');
      await page.waitForFunction(() => document.querySelector('img.totp-qr').complete && document.querySelector('img.totp-qr').naturalWidth > 0);
      await shot(page, `${vp}-flow-2fa-setup`);
      console.log('  ✓ flow: 2FA setup shows a QR code');
    }

    if (vp === 'desktop') {
      await page.evaluate(() => { location.hash = '#/keys'; });
      await settle(page);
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
