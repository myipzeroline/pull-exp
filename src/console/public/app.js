// zeroLotto admin console (single page, no dependencies). The server checks every permission again;
// the UI only hides what a user cannot do.
import {
  $root, h, nodes, api, session, toast, fail, busy, copy, icon, modal, confirmDialog, revealDialog, secretBox, onSubmit, field,
  input, formMsg, pageFrame, section, skeleton, empty, errorBox, fill, dropdown, badge, dateTh, dateLongTh, dateTimeTh, clockTh, timeTh, int,
  ago, inTime, todayKey, shiftDay, safeHref,
} from './ui.js';
import { flagFile, flagName } from './flags.js';

const BRAND = 'zeroLotto';
const S = { me: null };
const TYPES = [
  ['official', 'หวยทางการ'], ['stock', 'หวยหุ้นปกติ'], ['vip', 'หวยหุ้นวีไอพี'], ['special', 'หวยหุ้นพิเศษ'],
  ['visa', 'หวยหุ้นวีซ่า'], ['laos', 'หวยลาว'], ['hanoi', 'หวยฮานอย'], ['other', 'หวยอื่นๆ'],
];
const TYPE_ORDER = new Map(TYPES.map(([t], i) => [t, i]));
const ROLE_LABEL = { admin: 'ผู้ดูแล (admin)', viewer: 'ดูอย่างเดียว (viewer)' };
const isAdmin = () => S.me?.user?.role === 'admin';
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '');

const wordmark = () => h('span', { class: 'wordmark' }, 'zero', h('b', { text: 'Lotto' }));
const setTabTitle = (title) => {
  document.title = title ? `${title} · ${BRAND}` : BRAND;
};

// ---------- session ----------

session.onAuthError = (err) => {
  switch (err.code) {
    case 'unauthorized':
      S.me = null;
      renderLogin('หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบอีกครั้ง');
      return true;
    case 'mfa_required':
      renderTotp();
      return true;
    case 'password_change_required':
      renderForcePassword();
      return true;
    case 'mfa_setup_required':
      renderForceMfa();
      return true;
    default:
      return false;
  }
};

async function boot() {
  try {
    const r = await api('/me', { quiet: true });
    S.me = r.data;
    session.csrf = r.data.csrf;
  } catch (err) {
    if (err.code === 'mfa_required') return renderTotp();
    if (err.status === 401) return renderLogin();
    return $root.replaceChildren(h('main', { class: 'auth' }, h('div', { class: 'auth-card' }, h('div', { class: 'brand' }, wordmark()), errorBox(err, boot))));
  }
  if (S.me.user.mustChangePassword) return renderForcePassword();
  if (S.me.user.mfaEnforced && !S.me.user.totpEnabled) return renderForceMfa();
  return route();
}

async function logout() {
  await api('/logout', { method: 'POST', quiet: true }).catch(() => {});
  S.me = null;
  session.csrf = null;
  history.replaceState(null, '', '#/');
  renderLogin();
}

// ---------- sign-in screens ----------

function authCard(title, ...content) {
  $root.replaceChildren(h('main', { class: 'auth' }, h('div', { class: 'auth-card' },
    h('div', { class: 'brand' }, wordmark()), h('h1', { text: title }), content)));
  setTabTitle(title);
}

function renderLogin(message = '') {
  const form = h('form', { class: 'form', novalidate: true },
    field('อีเมล', input({ name: 'email', type: 'email', autocomplete: 'username', required: true })),
    field('รหัสผ่าน', input({ name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
    h('p', { class: 'form-msg', role: 'alert', text: message }),
    h('button', { class: 'btn primary block', type: 'submit' }, 'เข้าสู่ระบบ'));
  onSubmit(form, async (fd) => {
    const r = await api('/login', { method: 'POST', body: { email: fd.get('email'), password: fd.get('password') }, quiet: true });
    if (r.data.mfaRequired) renderTotp();
    else await boot();
  });
  authCard('เข้าสู่ระบบ', h('p', { class: 'auth-sub', text: 'หน้าดูแลระบบ API ผลหวย' }), form);
  form.querySelector('input').focus();
}

function codeInput() {
  const code = input({ name: 'code', class: 'inp code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true, 'aria-label': 'รหัส 6 หลัก' });
  code.addEventListener('input', () => {
    code.value = code.value.replace(/\D/g, '').slice(0, 6);
  });
  return code;
}

function recoveryInput() {
  const code = input({ name: 'code', class: 'inp code wide', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 11, required: true, placeholder: 'XXXX-XXXX', 'aria-label': 'รหัสสำรอง' });
  code.addEventListener('input', () => {
    code.value = code.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 9);
  });
  return code;
}

/** Second sign-in step: the app's 6-digit code, or (phone lost) one recovery code. */
function renderTotp({ recovery = false } = {}) {
  const code = recovery ? recoveryInput() : codeInput();
  const form = h('form', { class: 'form', novalidate: true }, code, formMsg(), h('button', { class: 'btn primary block', type: 'submit' }, 'ยืนยัน'));
  onSubmit(form, async (fd) => {
    await api('/login/totp', { method: 'POST', body: { code: String(fd.get('code')).trim() }, quiet: true }).catch((err) => {
      if (err.code === 'unauthorized') renderLogin(err.message);
      throw err;
    });
    await boot();
  });
  if (!recovery) {
    code.addEventListener('input', () => {
      if (code.value.length === 6) form.requestSubmit();
    });
  }
  authCard('ยืนยันตัวตน 2 ขั้นตอน',
    h('p', { class: 'note', text: recovery
      ? 'ใส่รหัสสำรอง 8 ตัวที่เก็บไว้ตอนเปิด 2FA แต่ละรหัสใช้ได้ครั้งเดียว'
      : 'ใส่รหัส 6 หลักจากแอป Authenticator ในมือถือของคุณ' }),
    form,
    h('div', { class: 'auth-links' },
      h('button', { class: 'linkbtn', type: 'button', on: { click: () => renderTotp({ recovery: !recovery }) } },
        recovery ? 'ใช้รหัสจากแอปแทน' : 'ไม่มีมือถือ? ใช้รหัสสำรอง'),
      h('button', { class: 'linkbtn', type: 'button', on: { click: logout } }, 'ใช้บัญชีอื่น')));
  code.focus();
}

function passwordForm({ onDone, submitLabel = 'บันทึกรหัสผ่านใหม่' }) {
  const form = h('form', { class: 'form', novalidate: true },
    field('รหัสผ่านปัจจุบัน', input({ name: 'current', type: 'password', autocomplete: 'current-password', required: true })),
    field('รหัสผ่านใหม่', input({ name: 'next', type: 'password', autocomplete: 'new-password', required: true, minlength: 10 }),
      'อย่างน้อย 10 ตัว มีทั้งตัวอักษรภาษาอังกฤษและตัวเลข'),
    field('ยืนยันรหัสผ่านใหม่', input({ name: 'again', type: 'password', autocomplete: 'new-password', required: true })),
    formMsg(),
    h('button', { class: 'btn primary', type: 'submit' }, submitLabel));
  onSubmit(form, async (fd) => {
    if (fd.get('next') !== fd.get('again')) throw new Error('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน');
    await api('/me/password', { method: 'POST', body: { current: fd.get('current'), next: fd.get('next') } });
    form.reset();
    await onDone();
  });
  return form;
}

function renderForcePassword() {
  authCard('ตั้งรหัสผ่านใหม่',
    h('p', { class: 'note', text: 'รหัสผ่านที่ได้รับใช้ได้ครั้งเดียว ตั้งรหัสผ่านของคุณเองก่อนเริ่มใช้งาน' }),
    passwordForm({ onDone: () => boot() }),
    h('button', { class: 'linkbtn', type: 'button', on: { click: logout } }, 'ออกจากระบบ'));
}

/** Admin accounts must turn on 2FA before anything else (REQUIRE_ADMIN_2FA). */
function renderForceMfa() {
  authCard('เปิดใช้ 2FA ก่อนเริ่มใช้งาน',
    h('p', { class: 'note', text: 'บัญชี admin แก้ผลหวย สร้าง API key และจัดการทีมได้ จึงต้องยืนยันตัวตน 2 ขั้นตอน ถ้ารหัสผ่านรั่ว คนอื่นก็ยังเข้าไม่ได้' }),
    totpSetup(async (codes) => {
      await refreshMe();
      recoveryCodesDialog(codes, () => route());
    }),
    h('button', { class: 'linkbtn', type: 'button', on: { click: logout } }, 'ออกจากระบบ'));
}

/** The ten recovery codes, shown once. Closing needs a deliberate click. */
function recoveryCodesDialog(codes, onClose = null) {
  const text = codes.join('\n');
  const copyBtn = h('button', {
    class: 'btn primary', type: 'button', autofocus: true,
    on: {
      click: async () => {
        if (!(await copy(text))) return;
        copyBtn.textContent = 'คัดลอกแล้ว';
        setTimeout(() => { copyBtn.textContent = 'คัดลอกทั้งหมด'; }, 2000);
      },
    },
  }, 'คัดลอกทั้งหมด');
  const m = modal({
    title: 'รหัสสำรอง 2FA',
    dismissable: false,
    content: h('div', { class: 'stack' },
      h('p', { class: 'note', text: 'ถ้ามือถือหายหรือเปลี่ยนเครื่อง ใช้รหัสเหล่านี้แทนรหัสจากแอปได้ รหัสละ 1 ครั้ง' }),
      h('ol', { class: 'codes', 'aria-label': 'รหัสสำรอง' }, codes.map((c) => h('li', null, h('code', { text: c })))),
      h('div', { class: 'callout warn', text: 'แสดงครั้งเดียว เก็บไว้ในที่ปลอดภัย เช่น password manager หรือพิมพ์เก็บไว้ อย่าเก็บไว้ในเครื่องเดียวกับแอป Authenticator' })),
    actions: [h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'เก็บไว้แล้ว ปิดหน้าต่าง'), copyBtn],
  });
  if (onClose) m.dlg.addEventListener('close', () => onClose());
  return m;
}

// ---------- shell ----------

// [path, label, icon, section, adminOnly]
const NAV = [
  ['/', 'ภาพรวม', 'dashboard', 'main'],
  ['/results', 'ผลหวย', 'ticket', 'main'],
  ['/lotteries', 'หวยทั้งหมด', 'grid', 'main'],
  ['/corrections', 'การแก้ไขผล', 'history', 'main'],
  ['/keys', 'API keys', 'key', 'connect'],
  ['/scraper', 'ตัวดึงข้อมูล', 'activity', 'system'],
  ['/users', 'ผู้ใช้', 'users', 'system', true],
  ['/logs', 'บันทึกการเปลี่ยนแปลง', 'log', 'system'],
];
const NAV_SECTIONS = { main: 'หลัก', connect: 'เชื่อมต่อเว็บไซต์', system: 'ระบบ' };

const isCurrent = (p, path) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`));

function navLinks(ctx) {
  const items = NAV.filter(([, , , , adminOnly]) => !adminOnly || isAdmin());
  return Object.entries(NAV_SECTIONS).map(([key, title]) => {
    const mine = items.filter((it) => it[3] === key);
    return mine.length ? h('nav', { class: 'nav', 'aria-label': title },
      h('div', { class: 'nav-title', text: title }),
      mine.map(([p, label, ic]) => h('a', { href: `#${p}`, 'aria-current': isCurrent(p, ctx.path) ? 'page' : null },
        icon(ic), h('span', { class: 'nav-label', text: label })))) : null;
  });
}

function sideContent(ctx) {
  return [
    h('div', { class: 'brand' }, h('span', { class: 'brand-text' }, wordmark(), h('span', { class: 'brand-sub', text: 'ระบบ API ผลหวย' }))),
    navLinks(ctx),
    h('p', { class: 'side-foot' }, h('a', { href: '/docs', target: '_blank', rel: 'noopener' }, 'เอกสาร API'), ' · ', h('span', { text: 'v1' })),
  ];
}

function profileMenu() {
  const u = S.me.user;
  const initial = ([...String(u.name || u.email || '?').trim()][0] ?? '?').toUpperCase();
  return dropdown('profile', {
    label: 'บัญชีของฉัน',
    button: [h('span', { class: 'avatar', 'aria-hidden': 'true', text: initial }), h('span', { class: 'menu-name', text: u.name })],
    panel: [
      h('div', { class: 'menu-head' }, h('strong', { text: u.name }), h('span', { class: 'small muted', text: u.email }),
        h('span', { class: 'small muted', text: ROLE_LABEL[u.role] ?? u.role })),
      h('a', { class: 'menu-item', role: 'menuitem', href: '#/account' }, 'บัญชีของฉัน'),
      h('button', { class: 'menu-item', type: 'button', role: 'menuitem', on: { click: () => logout() } }, 'ออกจากระบบ'),
    ],
  });
}

function renderShell(ctx, pageEl) {
  const drawer = h('dialog', { class: 'drawer', 'aria-label': 'เมนู' });
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer || e.target.closest('a')) drawer.close();
  });
  const top = h('header', { class: 'topbar' },
    h('button', {
      class: 'btn quiet icon-only menu-toggle', type: 'button', 'aria-label': 'เปิดเมนู',
      on: { click: () => { drawer.replaceChildren(...nodes(sideContent(ctx))); drawer.showModal(); } },
    }, icon('menu')),
    h('div', { class: 'brand topbar-brand' }, wordmark()),
    h('div', { class: 'topbar-end' }, profileMenu()));
  $root.replaceChildren(h('div', { class: 'shell' },
    h('aside', { class: 'side' }, sideContent(ctx)),
    h('div', { class: 'main' }, top, h('main', { id: 'content' }, pageEl)),
    drawer));
  setTabTitle(pageEl.dataset?.tab);
}

// ---------- router ----------

let current = null;
const go = (path) => {
  if (location.hash === `#${path}`) route();
  else location.hash = `#${path}`;
};

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const cut = raw.indexOf('?');
  const path = decodeURI(cut < 0 ? raw : raw.slice(0, cut));
  return { path: path.replace(/\/+$/, '') || '/', query: new URLSearchParams(cut < 0 ? '' : raw.slice(cut + 1)) };
}

function matchRoute(pattern, path) {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(b[i])) return null;
      params[a[i].slice(1)] = b[i];
    } else if (a[i] !== b[i]) return null;
  }
  return params;
}

const withQuery = (path, params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '' && v !== false));
  return q.size ? `${path}?${q}` : path;
};

const ROUTES = [
  ['/', overviewPage],
  ['/results', resultsPage],
  ['/lotteries', lotteriesPage],
  ['/lotteries/:slug', lotteryPage],
  ['/corrections', correctionsPage],
  ['/keys', keysPage],
  ['/scraper', scraperPage],
  ['/users', (ctx) => (isAdmin() ? usersPage(ctx) : go('/'))],
  ['/logs', logsPage],
  ['/account', accountPage],
];

function route() {
  if (!S.me) return undefined;
  current?.abort();
  const ac = new AbortController();
  current = ac;
  const { path, query } = parseHash();
  const ctx = {
    path, query,
    alive: () => !ac.signal.aborted,
    every(ms, fn) {
      const timer = setInterval(() => {
        if (document.visibilityState === 'visible') fn();
      }, ms);
      ac.signal.addEventListener('abort', () => clearInterval(timer));
    },
  };
  for (const [pattern, handler] of ROUTES) {
    const params = matchRoute(pattern, path);
    if (params) {
      ctx.params = params;
      return handler(ctx);
    }
  }
  return go('/');
}
window.addEventListener('hashchange', route);

// ---------- shared pieces ----------

const fact = (label, value) => h('span', null, `${label} `, h('strong', { text: value }));
const swatch = () => h('span', { class: 'swatch', 'aria-hidden': 'true' });
/** A lottery type: colored square + its Thai name (the name, not the color, carries the meaning). */
const typeTag = (type, name) => h('span', { class: 'ttag', 'data-type': type }, swatch(), h('span', { text: name }));
/** The lottery's country flag (flag-icons SVG), or nothing when the source names no known country. */
function flagImg(flag, { large = false } = {}) {
  const file = flagFile(flag);
  if (!file) return null;
  const name = flagName(flag);
  return h('img', { class: `flag${large ? ' lg' : ''}`, src: `/admin/assets/${file}`, alt: name, title: name, width: large ? 32 : 20, height: large ? 24 : 15, decoding: 'async' });
}
const kvList = (pairs) => h('dl', { class: 'kv' }, pairs.filter(Boolean).map(([k, v]) => [h('dt', { text: k }), h('dd', null, v)]));

function numbers(r, { large = false, top2 = false } = {}) {
  const n = (label, value, main = false) => h('div', { class: `n${main ? ' main' : ''}${large ? ' lg' : ''}` },
    h('span', { class: 'n-label', text: label }), h('span', { class: 'n-val', text: value }));
  return h('div', { class: 'nums' }, n('ผลรางวัล', r.number, true), n('3 ตัวบน', r.top3), top2 ? n('2 ตัวบน', r.top2) : null, n('2 ตัวล่าง', r.bottom2));
}

function resultRow(r, { showDate = false, fresh = false } = {}) {
  const meta = [showDate ? dateTh(r.drawDate) : null, r.drawTime ? `ออกผล ${r.drawTime} น.` : null].filter(Boolean).join(' · ');
  return h('li', { class: `res-row${fresh ? ' is-new' : ''}` },
    h('div', { class: 'res-name' },
      h('a', { href: `#/lotteries/${encodeURIComponent(r.slug)}` }, flagImg(r.flag), h('span', { text: r.name })),
      meta || r.origin === 'telegram' ? h('span', { class: 'res-meta' }, meta, r.origin === 'telegram' ? [meta ? ' ' : null, badge('info', 'จาก Telegram')] : null) : null),
    numbers(r));
}

/** [type, rows] pairs in the source's group order. */
function groupByType(results) {
  const groups = new Map();
  for (const r of results) {
    if (!groups.has(r.type)) groups.set(r.type, []);
    groups.get(r.type).push(r);
  }
  return [...groups.entries()].sort(([a], [b]) => (TYPE_ORDER.get(a) ?? 99) - (TYPE_ORDER.get(b) ?? 99));
}

/** Results grouped by lottery type, each group on a band of its type's color. */
function resultsList(results, { fresh = new Set(), showDate = false } = {}) {
  return groupByType(results)
    .map(([type, rows]) => h('div', { class: 'res-group', 'data-type': type, id: `g-${type}` },
      h('div', { class: 'res-group-head' }, swatch(), h('span', { text: rows[0].typeName }), h('span', { class: 'count', text: `· ${int(rows.length)} หวย` })),
      h('ul', { class: 'res' }, rows.map((r) => resultRow(r, { showDate, fresh: fresh.has(r.slug) })))));
}

function typeChips(selected, onPick, counts = null) {
  return h('div', { class: 'chips', role: 'group', 'aria-label': 'ประเภทหวย' },
    [['', 'ทั้งหมด'], ...TYPES].map(([t, label]) => h('button', {
      class: 'chip', type: 'button', 'data-type': t || null, 'aria-pressed': String(selected === t), on: { click: () => onPick(t) },
    }, t ? swatch() : null, label, counts && t && counts.get(t) != null ? h('span', { class: 'count', text: int(counts.get(t)) }) : null)));
}

function searchBox(placeholder, onInput) {
  const box = h('input', { class: 'inp', type: 'search', placeholder, 'aria-label': placeholder, autocomplete: 'off' });
  box.addEventListener('input', () => onInput(box.value.trim().toLowerCase()));
  return h('div', { class: 'search' }, icon('search'), box);
}

function pager({ page, totalPages, total, unit, onPage }) {
  const info = totalPages > 1 ? `หน้า ${int(page)} จาก ${int(totalPages)} · ${int(total)} ${unit}` : `${int(total)} ${unit}`;
  return h('nav', { class: 'pager', 'aria-label': 'เปลี่ยนหน้า' },
    h('span', { class: 'pager-info', text: info }),
    totalPages > 1 ? [
      h('button', { class: 'btn sm', type: 'button', disabled: page <= 1, on: { click: () => onPage(page - 1) } }, icon('left'), 'ก่อนหน้า'),
      h('button', { class: 'btn sm', type: 'button', disabled: page >= totalPages, on: { click: () => onPage(page + 1) } }, 'ถัดไป', icon('right')),
    ] : null);
}

function healthLine(lastPollAt, status, { via = null, lastResultAt = null } = {}) {
  const ok = status === 'ok';
  const text = via === 'results'
    ? `เว็บต้นทางหยุดพักอยู่ ผลใหม่ยังเข้าทาง Telegram (ล่าสุด ${ago(lastResultAt)})`
    : lastPollAt ? `ดึงผลล่าสุดสำเร็จ ${ago(lastPollAt)}` : 'ยังไม่เคยดึงผลสำเร็จ ตรวจว่าตัวดึงข้อมูลกำลังทำงาน';
  return h('div', { class: 'health' }, badge(ok ? 'ok' : 'wait', ok ? 'ทำงานปกติ' : 'ข้อมูลอาจไม่อัปเดต'), h('span', { class: 'health-text', text }));
}

const PAUSE_REASON = {
  rate_limited: 'เว็บต้นทางแจ้งว่าเรียกถี่เกินไป (HTTP 429)',
  forbidden: 'เว็บต้นทางปฏิเสธการเข้าถึง (HTTP 403)',
  challenge: 'เว็บต้นทางขึ้นหน้าตรวจสอบบอท (Cloudflare)',
  unavailable: 'เว็บต้นทางขอให้กลับมาทีหลัง (HTTP 503)',
};
const PUSHBACK_RE = /^Source asked us to back off \((\w+), HTTP (\d+)\); paused until (\S+)$/;

/** The newest error of a job, when it is newer than its last success (a push-back reads as Thai, Bangkok time). */
function openError(job) {
  if (!job?.lastErrorAt) return null;
  if (job.lastSuccessAt && new Date(job.lastSuccessAt) > new Date(job.lastErrorAt)) return null;
  const m = PUSHBACK_RE.exec(job.lastError ?? '');
  if (m) {
    return h('p', { class: 'callout err' }, `ข้อผิดพลาดล่าสุด ${dateTimeTh(job.lastErrorAt)}: `,
      h('span', { text: `${PAUSE_REASON[m[1]] ?? `เว็บต้นทางขอให้หยุดพัก (HTTP ${m[2]})`} ระบบหยุดดึงถึง ${dateTimeTh(m[3])}` }));
  }
  return h('p', { class: 'callout err' }, `ข้อผิดพลาดล่าสุด ${dateTimeTh(job.lastErrorAt)}: `, h('span', { class: 'mono', text: job.lastError ?? '' }));
}

/** The source asked us to stop: until when, why, and that nothing needs doing. */
function pauseCallout(source) {
  const until = source?.coolingDownUntil;
  if (!until || new Date(until) <= new Date()) return null;
  return h('div', { class: 'callout err' },
    h('strong', { text: `หยุดดึงชั่วคราวถึง ${dateTimeTh(until)} (${inTime(until)})` }),
    h('span', { text: `${PAUSE_REASON[source.reason] ?? 'เว็บต้นทางขอให้หยุดพัก'} ระบบจะไม่ส่งคำขอเลยจนพ้นเวลานี้ แล้วลองใหม่เอง ไม่ต้องทำอะไร ถ้าเกิดซ้ำ ระบบจะพักนานขึ้นทีละเท่าตัว (สูงสุด 6 ชั่วโมง)` }),
    h('span', { text: 'ผลที่มีอยู่แล้วยังเรียกผ่าน API ได้ตามปกติ แต่ผลใหม่จะเข้าหลังพ้นช่วงพัก' }));
}

/** Easing back in after a push-back: polls first, history less often for a day. */
function recoveryNote(recovery) {
  if (!recovery) return null;
  const pollsLeft = Math.max(0, 3 - (recovery.okPolls ?? 0));
  return h('div', { class: 'callout' },
    h('strong', { text: 'กำลังกลับมาดึงแบบค่อยเป็นค่อยไป หลังเว็บต้นทางขอให้พัก' }),
    h('span', { text: [
      pollsLeft ? `ตอนนี้ดึงเฉพาะหน้าผลก่อน (ผ่านแล้ว ${int(recovery.okPolls ?? 0)} จาก 3 รอบ) ยังไม่ตรวจผลย้อนหลัง` : 'หน้าผลกลับมาดึงได้ปกติแล้ว',
      `ตรวจผลย้อนหลังห่างขึ้นเป็นราวทุก 3 ชั่วโมงถึง ${dateTimeTh(recovery.slowUntil)}`,
    ].join(' · ') }));
}

// ---------- corrections: shared pieces ----------

const pairText = (top, bottom) => `${top} · ล่าง ${bottom}`;
/** "999999 · ล่าง 11 → 605203 · ล่าง 01": the old value struck through, the new one strong. */
const change = (oldTop, oldBottom, newTop, newBottom) => h('span', { class: 'chg' },
  h('s', { text: pairText(oldTop, oldBottom) }), icon('arrow'), h('strong', { text: pairText(newTop, newBottom) }));
const ORIGIN = { source: 'เว็บต้นทางแก้', manual: 'แก้และล็อกโดยทีม', unlock: 'ปลดล็อก กลับไปใช้ผลต้นทาง' };
const originText = (r) => (r.origin === 'source' ? ORIGIN.source : `${ORIGIN[r.origin] ?? r.origin}${r.actorLabel ? ` · ${r.actorLabel}` : ''}`);

/** Status of one stored draw: locked by the team, corrected afterwards, or out of step with the source. */
function drawBadges(d) {
  return h('span', { class: 'badges' }, nodes(
    d.locked ? h('span', { class: 'badge b-info', title: [d.lockedBy, d.lockedReason].filter(Boolean).join(' · ') || null }, 'ล็อกไว้') : null,
    d.locked && d.sourceTop ? badge('err', 'ต้นทางไม่ตรง') : null,
    d.revision > 1 ? badge('wait', `แก้ไข ${int(d.revision - 1)} ครั้ง`) : null,
    d.origin === 'telegram' ? h('span', { class: 'badge b-info', title: 'อ่านจากรูปในกลุ่ม Telegram ยังไม่ได้ยืนยันกับเว็บต้นทาง' }, 'จาก Telegram') : null));
}

const digits = (name, label, maxlength, value = '') => {
  const el = input({ name, inputmode: 'numeric', maxlength, required: true, value, class: 'inp num', 'aria-label': label });
  el.addEventListener('input', () => { el.value = el.value.replace(/\D/g, '').slice(0, maxlength); });
  return field(label, el);
};
const reasonField = () => field('เหตุผล (จำเป็น)', h('textarea', { class: 'inp prose', name: 'reason', rows: 2, maxlength: 500, required: true, placeholder: 'เช่น ตรวจกับประกาศทางการแล้ว ต้นทางลงเลขผิด' }),
  'บันทึกไว้ในประวัติการแก้ไขและบันทึกการเปลี่ยนแปลง');

/** Admin: set the right numbers for one draw and lock them (also adds a draw the source never published). */
function overrideDialog({ lottery, draw = null, onDone }) {
  const dateInput = draw ? null : input({ name: 'date', type: 'date', required: true, value: todayKey(), max: todayKey() });
  const form = h('form', { class: 'form', novalidate: true },
    draw ? h('p', { class: 'note' }, 'ผลในระบบตอนนี้: ', h('strong', { class: 'num', text: pairText(draw.number, draw.bottom2) })) : field('งวดวันที่', dateInput),
    h('div', { class: 'row fields' }, digits('top', 'ผลรางวัล', 16, draw?.number ?? ''), digits('bottom', '2 ตัวล่าง', 8, draw?.bottom2 ?? '')),
    reasonField(),
    h('p', { class: 'callout', text: 'บันทึกแล้วผลนี้จะถูกล็อก ตัวดึงข้อมูลจะไม่เขียนทับจนกว่าจะปลดล็อก ถ้าเว็บต้นทางยังแสดงเลขอื่น ระบบจะขึ้นเตือนว่าไม่ตรงกัน' }),
    formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, icon('lock'), 'บันทึกและล็อก')));
  const m = modal({ title: draw ? `แก้ผล ${lottery.name} งวด ${dateTh(draw.drawDate)}` : `เพิ่มหรือแก้ผล ${lottery.name}`, content: form });
  onSubmit(form, async (fd) => {
    const date = draw?.drawDate ?? String(fd.get('date'));
    if (!isYmd(date)) throw new Error('เลือกงวดวันที่');
    const body = { top: String(fd.get('top')), bottom: String(fd.get('bottom')), reason: String(fd.get('reason')).trim() };
    if (!body.top || !body.bottom) throw new Error('ใส่ผลรางวัลและ 2 ตัวล่าง');
    if (body.reason.length < 3) throw new Error('ใส่เหตุผลอย่างน้อย 3 ตัวอักษร');
    await api(`/draws/${encodeURIComponent(lottery.slug)}/${date}/override`, { method: 'POST', body });
    m.close();
    toast('บันทึกและล็อกผลแล้ว API แสดงผลใหม่ภายใน 1 นาที');
    await onDone?.();
  });
  (dateInput ?? form.querySelector('input[name=top]')).focus();
}

/** Admin: follow the source again; its current value (if different) is applied at once. */
function unlockDialog({ lottery, draw, onDone }) {
  const what = draw.sourceTop
    ? h('p', { class: 'note' }, 'ผลจะเปลี่ยนเป็นค่าของเว็บต้นทางทันที: ', change(draw.number, draw.bottom2, draw.sourceTop, draw.sourceBottom ?? draw.bottom2))
    : h('p', { class: 'note', text: 'เว็บต้นทางแสดงผลตรงกับที่ล็อกไว้ ผลจะเหมือนเดิม และระบบจะอัปเดตตามต้นทางอีกครั้งถ้ามีการแก้' });
  const form = h('form', { class: 'form', novalidate: true }, what, reasonField(), formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, icon('unlock'), 'ปลดล็อก')));
  const m = modal({ title: `ปลดล็อกผล ${lottery.name} งวด ${dateTh(draw.drawDate)}`, content: form });
  onSubmit(form, async (fd) => {
    const reason = String(fd.get('reason')).trim();
    if (reason.length < 3) throw new Error('ใส่เหตุผลอย่างน้อย 3 ตัวอักษร');
    await api(`/draws/${encodeURIComponent(lottery.slug)}/${draw.drawDate}/unlock`, { method: 'POST', body: { reason } });
    m.close();
    toast('ปลดล็อกแล้ว ระบบกลับไปใช้ผลจากเว็บต้นทาง');
    await onDone?.();
  });
  form.querySelector('textarea').focus();
}

/** One draw's change history, newest first (shown inline under its row). */
function revisionList(revisions) {
  if (!revisions.length) return h('p', { class: 'muted small', text: 'ยังไม่เคยเปลี่ยนตัวเลข (ล็อกไว้ด้วยค่าเดิม)' });
  return h('ol', { class: 'revs' }, revisions.map((r) => h('li', null,
    h('span', { class: 'revs-when', text: dateTimeTh(r.at) }),
    change(r.oldTop, r.oldBottom, r.newTop, r.newBottom),
    h('span', { class: 't-sub', text: [originText(r), r.reason ? `เหตุผล: ${r.reason}` : null].filter(Boolean).join(' · ') }))));
}

/** The address websites call: PUBLIC_URL when the server has one, else the address the console was opened at. */
const apiBase = () => S.me?.publicUrl ?? location.origin;
const apiExample = (path, key = 'lt_ใส่ API key') => `curl -H "x-api-key: ${key}" \\\n  ${apiBase()}${path}`;

// ---------- overview ----------

function overviewPage(ctx) {
  const healthSlot = h('div', null, skeleton(1));
  const todaySlot = h('div', null, skeleton(4));
  const correctionsSlot = h('div');
  const live = h('span', { class: 'live on' }, h('i', { 'aria-hidden': 'true' }), 'อัปเดตเองทุก 30 วินาที');
  const seen = new Set();
  let first = true;
  renderShell(ctx, pageFrame({
    title: 'ภาพรวม',
    sub: dateLongTh(todayKey()),
    actions: isAdmin() ? h('button', { class: 'btn primary', type: 'button', on: { click: () => createKeyDialog(() => go('/keys')) } }, icon('plus'), 'สร้าง API key') : null,
  },
  section({ title: 'สถานะระบบ' }, healthSlot),
  correctionsSlot,
  section({ title: 'ผลวันนี้', aside: live, flush: true }, todaySlot)));

  const load = async (refresh = false) => {
    try {
      const { data } = await api('/overview');
      if (!ctx.alive()) return;
      const fresh = new Set();
      for (const r of data.today) {
        const k = `${r.slug}|${r.drawDate}|${r.number}|${r.bottom2}`;
        if (!first && !seen.has(k)) fresh.add(r.slug);
        seen.add(k);
      }
      first = false;
      healthSlot.replaceChildren(...nodes(
        healthLine(data.health.lastPollAt, data.health.status, data.health),
        pauseCallout(data.scraper?.source) ?? [openError(data.jobs['poll-latest']), recoveryNote(data.scraper?.recovery)],
        h('div', { class: 'facts' },
          fact('ผลวันนี้', `${int(data.counts.today)} หวย`),
          fact('ประวัติย้อนหลังครบ', `${int(data.counts.historySynced)}/${int(data.counts.lotteries)} หวย`),
          fact('ผลในระบบ', `${int(data.counts.draws)} งวด`),
          fact('API key ที่ใช้งาน', int(data.counts.keysActive)),
          fact('เรียก API แล้ว', `${int(data.counts.requests)} ครั้ง`)),
        data.conflicts.length ? conflictsCallout(data.conflicts) : null,
        data.telegramMismatches?.length ? telegramMismatchCallout(data.telegramMismatches) : null));
      correctionsSlot.replaceChildren(...nodes(data.corrections.length ? section({
        title: 'ผลที่ถูกแก้ไขล่าสุด', sub: '7 วันที่ผ่านมา', aside: h('a', { href: '#/corrections' }, 'ดูทั้งหมด'),
      }, h('ul', { class: 'revs' }, data.corrections.map((r) => h('li', null,
        h('a', { href: `#/lotteries/${encodeURIComponent(r.slug)}` }, flagImg(r.flag), h('span', { text: `${r.name} · ${dateTh(r.drawDate)}` })),
        change(r.oldTop, r.oldBottom, r.newTop, r.newBottom),
        h('span', { class: 't-sub', text: `${originText(r)} · ${ago(r.at)}` }))))) : null));
      const jump = (type) => document.getElementById(`g-${type}`)?.scrollIntoView({
        block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
      todaySlot.replaceChildren(...nodes(data.today.length
        ? [h('div', { class: 'chips legend', role: 'group', 'aria-label': 'ไปที่ประเภท' },
          groupByType(data.today).map(([type, rows]) => h('button', { class: 'chip', type: 'button', 'data-type': type, on: { click: () => jump(type) } },
            swatch(), rows[0].typeName, h('span', { class: 'count', text: int(rows.length) })))),
        resultsList(data.today, { fresh })]
        : empty('ยังไม่มีผลของวันนี้', 'ผลจะขึ้นที่นี่เองเมื่อหวยแต่ละตัวออก ไม่ต้องรีเฟรชหน้า')));
    } catch (err) {
      if (!err.handled && !refresh) healthSlot.replaceChildren(errorBox(err, () => load()));
    }
  };
  load();
  ctx.every(30_000, () => load(true));
}

// ---------- results ----------

function resultsPage(ctx) {
  const date = isYmd(ctx.query.get('date')) ? ctx.query.get('date') : todayKey();
  const type = ctx.query.get('type') ?? '';
  const isToday = date === todayKey();
  const open = (params) => go(withQuery('/results', { date: params.date ?? date, type: params.type ?? type }));
  let all = [];
  let q = '';
  const slot = h('div', null, skeleton(5));
  const head = h('div', { class: 'section-head' }, h('h2', { text: `ผลวันที่ ${dateTh(date)}` }), h('span', { class: 'aside' }));
  const dateBox = h('input', { class: 'inp', type: 'date', value: date, max: todayKey(), 'aria-label': 'เลือกวันที่' });
  dateBox.addEventListener('change', () => {
    if (isYmd(dateBox.value)) open({ date: dateBox.value });
  });
  const draw = () => {
    const rows = all.filter((r) => (!type || r.type === type) && (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)));
    head.querySelector('.aside').textContent = `${int(rows.length)} หวย`;
    slot.replaceChildren(...nodes(rows.length
      ? resultsList(rows)
      : empty(all.length ? 'ไม่พบหวยที่ค้นหา' : 'ยังไม่มีผลของวันนี้', all.length ? 'ลองเปลี่ยนคำค้นหรือประเภท' : (isToday ? 'ผลจะขึ้นเองเมื่อหวยแต่ละตัวออก' : 'วันนี้ไม่มีหวยที่ออกผล หรือยังไม่ได้ดึงประวัติของวันนี้'))));
  };
  renderShell(ctx, pageFrame({ title: 'ผลหวย', sub: 'แยกตามประเภท' },
    h('div', { class: 'toolbar' },
      h('div', { class: 'dates' },
        h('button', { class: 'btn sm icon-only', type: 'button', 'aria-label': 'วันก่อนหน้า', on: { click: () => open({ date: shiftDay(date, -1) }) } }, icon('left')),
        dateBox,
        h('button', { class: 'btn sm icon-only', type: 'button', 'aria-label': 'วันถัดไป', disabled: isToday, on: { click: () => open({ date: shiftDay(date, 1) }) } }, icon('right')),
        isToday ? null : h('button', { class: 'btn sm', type: 'button', on: { click: () => open({ date: todayKey() }) } }, 'วันนี้')),
      h('span', { class: 'spacer' }),
      searchBox('ค้นหาชื่อหวย', (v) => { q = v; draw(); })),
    typeChips(type, (t) => open({ type: t })),
    h('section', { class: 'section flush' }, head, slot)));

  const load = async (refresh = false) => {
    try {
      const { data } = await api(`/results?date=${date}`);
      if (!ctx.alive()) return;
      all = data.results;
      draw();
    } catch (err) {
      if (!err.handled && !refresh) slot.replaceChildren(errorBox(err, () => load()));
    }
  };
  load();
  if (isToday) ctx.every(30_000, () => load(true));
}

// ---------- lotteries ----------

function lotteriesPage(ctx) {
  const type = ctx.query.get('type') ?? '';
  let all = [];
  let q = '';
  const slot = h('div', null, skeleton(6));
  const chipsSlot = h('div', null, typeChips(type, () => {}));
  const draw = () => {
    const rows = all.filter((l) => (!type || l.type === type) && (!q || l.name.toLowerCase().includes(q) || l.slug.includes(q)));
    slot.replaceChildren(...nodes(rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['หวย', 'ประเภท', 'ออกผล', 'งวดล่าสุด', 'ผลในระบบ', 'ประวัติย้อนหลัง', 'ต้นทาง'].map((c, i) => h('th', { class: [i === 4 ? 'r' : '', [1, 4, 6].includes(i) ? 'hide-sm' : ''].join(' ').trim() || null, scope: 'col', text: c })))),
      h('tbody', null, rows.map((l) => h('tr', { class: l.isActive ? null : 'is-off' },
        h('td', { class: 't-name' }, h('a', { href: `#/lotteries/${encodeURIComponent(l.slug)}` }, flagImg(l.flag), h('span', { text: l.name })), h('span', { class: 't-sub mono indent', text: l.slug })),
        h('td', { class: 'hide-sm' }, typeTag(l.type, l.typeName)),
        h('td', { class: 'nowrap', text: l.drawTime ? `${l.drawTime} น.` : '–' }),
        h('td', { class: 'nowrap', text: dateTh(l.lastDrawDate) }),
        h('td', { class: 'r num hide-sm', text: int(l.draws) }),
        h('td', null, l.historySynced ? badge('ok', 'ครบแล้ว') : badge('wait', l.draws ? 'กำลังดึง' : 'ยังไม่ได้ดึง')),
        h('td', { class: 'hide-sm' }, l.isActive ? badge('ok', 'เปิด') : badge('idle', 'ปิดชั่วคราว')))))))
      : empty('ไม่พบหวยที่ค้นหา', 'ลองเปลี่ยนคำค้นหรือประเภท')));
  };
  renderShell(ctx, pageFrame({ title: 'หวยทั้งหมด', sub: 'รายชื่อหวยจากเว็บต้นทาง' },
    h('div', { class: 'toolbar' }, chipsSlot, h('span', { class: 'spacer' }), searchBox('ค้นหาชื่อหรือ slug', (v) => { q = v; draw(); })),
    h('section', { class: 'section flush' }, slot)));
  api('/lotteries').then(({ data }) => {
    if (!ctx.alive()) return;
    all = data;
    const counts = new Map();
    for (const l of data) counts.set(l.type, (counts.get(l.type) ?? 0) + 1);
    chipsSlot.replaceChildren(typeChips(type, (t) => go(withQuery('/lotteries', { type: t })), counts));
    draw();
  }).catch((err) => {
    if (!err.handled) slot.replaceChildren(errorBox(err, () => route()));
  });
}

async function lotteryPage(ctx) {
  const { slug } = ctx.params;
  const page = Math.max(1, Number.parseInt(ctx.query.get('page'), 10) || 1);
  const back = h('a', { href: '#/lotteries' }, icon('back'), 'หวยทั้งหมด');
  renderShell(ctx, pageFrame({ title: 'กำลังโหลด…', crumb: back }, skeleton(4)));
  let lottery;
  try {
    lottery = (await api(`/lotteries/${encodeURIComponent(slug)}`)).data;
  } catch (err) {
    if (!err.handled && ctx.alive()) renderShell(ctx, pageFrame({ title: 'ไม่พบหวย', crumb: back }, errorBox(err)));
    return;
  }
  if (!ctx.alive()) return;
  const historySlot = h('div', null, skeleton(6));
  const apiPath = `/v1/lotteries/${lottery.slug}/results`;
  const reload = () => route();
  const addResult = isAdmin()
    ? h('button', { class: 'btn sm', type: 'button', on: { click: () => overrideDialog({ lottery, onDone: reload }) } }, icon('edit'), 'เพิ่ม/แก้ผลงวดอื่น')
    : null;
  // the newest draw sits on a field of the lottery's type color
  const latestSection = section({ title: 'งวดล่าสุด', aside: lottery.latest ? dateLongTh(lottery.latest.drawDate) : null },
    lottery.latest
      ? h('div', { class: 'latest' }, numbers(lottery.latest, { large: true, top2: true }))
      : empty('ยังไม่มีผลในระบบ', 'ผลจะขึ้นเมื่อดึงข้อมูลของหวยนี้ได้'));
  latestSection.classList.add('typed');
  latestSection.dataset.type = lottery.type;
  renderShell(ctx, pageFrame({ title: [flagImg(lottery.flag, { large: true }), lottery.name], tab: lottery.name, crumb: back },
    h('div', { class: 'split' },
      latestSection,
      section({ title: 'ข้อมูลหวย' }, kvList([
        ['ประเภท', typeTag(lottery.type, lottery.typeName)],
        flagName(lottery.flag) ? ['ประเทศ', h('span', { class: 'flagged' }, flagImg(lottery.flag), h('span', { text: flagName(lottery.flag) }))] : null,
        ['เวลาออกผล', lottery.drawTime ? `${lottery.drawTime} น. (เวลาไทย)` : '–'],
        ['slug', h('span', { class: 'mono', text: lottery.slug })],
        ['ต้นทาง', lottery.isActive ? badge('ok', 'เปิด') : badge('idle', 'ปิดชั่วคราว')],
        ['ประวัติย้อนหลัง', lottery.historySynced ? badge('ok', 'ดึงครบแล้ว') : badge('wait', 'กำลังดึง')],
        lottery.sourceUrl ? ['เว็บผลอ้างอิง', h('a', { href: safeHref(lottery.sourceUrl), target: '_blank', rel: 'noopener noreferrer' }, 'เปิดเว็บ ', icon('external'))] : null,
      ]))),
    section({ title: 'ผลย้อนหลัง', flush: true, aside: addResult }, historySlot),
    section({ title: 'เรียกผลหวยนี้ผ่าน API' },
      h('pre', { class: 'code', text: apiExample(apiPath) }),
      h('div', { class: 'row' },
        h('button', { class: 'btn sm', type: 'button', on: { click: () => copy(`${apiBase()}${apiPath}`) } }, icon('copy'), 'คัดลอก URL'),
        h('a', { class: 'btn sm quiet', href: '/docs', target: '_blank', rel: 'noopener' }, 'เอกสาร API ', icon('external'))))));

  const cols = 7;
  const hasHistory = (d) => d.revision > 1 || d.locked;
  const editBtn = (d, { label = true } = {}) => {
    const text = `แก้ผลงวด ${dateTh(d.drawDate)}`;
    return h('button', {
      class: `btn sm quiet${label ? '' : ' icon-only'}`, type: 'button', title: text, 'aria-label': label ? null : text,
      on: { click: () => overrideDialog({ lottery, draw: d, onDone: reload }) },
    }, icon('edit'), label ? 'แก้ผล' : null);
  };
  const unlockBtn = (d) => h('button', { class: 'btn sm quiet', type: 'button', on: { click: () => unlockDialog({ lottery, draw: d, onDone: reload }) } }, icon('unlock'), 'ปลดล็อก');

  /** Open a panel under the row: lock details and change history; on phones also the row's actions. */
  const togglePanel = async (row, d) => {
    const toggles = row.querySelectorAll('[aria-expanded]');
    if (row.nextElementSibling?.classList.contains('hist-row')) {
      row.nextElementSibling.remove();
      for (const t of toggles) t.setAttribute('aria-expanded', 'false');
      return;
    }
    for (const t of toggles) t.setAttribute('aria-expanded', 'true');
    const acts = isAdmin() ? h('div', { class: 'row show-sm' }, editBtn(d), d.locked ? unlockBtn(d) : null) : null;
    const cell = h('td', { colspan: cols });
    row.after(h('tr', { class: 'hist-row' }, cell));
    if (!hasHistory(d)) return cell.replaceChildren(...nodes(acts));
    cell.replaceChildren(...nodes(acts, h('p', { class: 'muted small', text: 'กำลังโหลด…' })));
    try {
      const { data: detail } = await api(`/draws/${encodeURIComponent(slug)}/${d.drawDate}`);
      cell.replaceChildren(...nodes(
        acts,
        detail.locked ? h('p', { class: 'small' }, 'ล็อกโดย ', h('strong', { text: detail.lockedBy ?? '–' }), ` เมื่อ ${dateTimeTh(detail.lockedAt)}`,
          detail.lockedReason ? ` · เหตุผล: ${detail.lockedReason}` : '') : null,
        revisionList(detail.revisions)));
    } catch (err) {
      cell.replaceChildren(...nodes(acts, h('p', { class: 'callout err', text: err.message })));
    }
    return undefined;
  };
  const rowActions = (d, row) => {
    const wide = [];
    if (hasHistory(d)) wide.push(h('button', { class: 'btn sm quiet', type: 'button', 'aria-expanded': 'false', on: { click: () => togglePanel(row, d) } }, icon('history'), 'ประวัติ'));
    if (isAdmin()) {
      wide.push(editBtn(d, { label: hasHistory(d) }));
      if (d.locked) wide.push(unlockBtn(d));
    }
    const narrow = isAdmin() || hasHistory(d)
      ? h('button', { class: 'btn sm quiet icon-only show-sm expander', type: 'button', 'aria-expanded': 'false', 'aria-label': `รายละเอียดงวด ${dateTh(d.drawDate)}`, on: { click: () => togglePanel(row, d) } }, icon('right'))
      : null;
    return nodes(h('div', { class: 'row-actions hide-sm' }, wide), narrow);
  };
  fill(historySlot, () => api(`/lotteries/${encodeURIComponent(slug)}/results?page=${page}&limit=30`), ({ data }) => (data.items.length ? [
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['งวดวันที่', 'ผลรางวัล', '3 ตัวบน', '2 ตัวบน', '2 ตัวล่าง', 'สถานะ', ''].map((c, i) => h('th', { scope: 'col', class: [2, 3, 5].includes(i) ? 'hide-sm' : null, text: c })))),
      h('tbody', null, data.items.map((d) => {
        const narrowBadges = drawBadges(d);
        narrowBadges.classList.add('show-sm');
        const row = h('tr', { class: d.locked && d.sourceTop ? 'is-conflict' : null },
          h('td', null, h('span', { class: 'nowrap', text: dateTh(d.drawDate) }), narrowBadges),
          h('td', { class: 'numcell main', text: d.number }),
          h('td', { class: 'numcell hide-sm', text: d.top3 }),
          h('td', { class: 'numcell hide-sm', text: d.top2 }),
          h('td', { class: 'numcell', text: d.bottom2 }),
          h('td', { class: 'hide-sm' }, drawBadges(d)));
        row.append(h('td', { class: 'r' }, rowActions(d, row)));
        return row;
      })))),
    pager({ page: data.page, totalPages: data.totalPages, total: data.total, unit: 'งวด', onPage: (p) => go(withQuery(`/lotteries/${slug}`, { page: p })) }),
  ] : empty('ยังไม่มีผลย้อนหลัง', 'ระบบจะดึงประวัติของหวยนี้ให้เองในเบื้องหลัง')));
}

// ---------- corrections ----------

function conflictsCallout(conflicts, { onUnlock = null } = {}) {
  return h('div', { class: 'callout err' },
    h('strong', { text: `ผลที่ล็อกไว้ไม่ตรงกับเว็บต้นทาง ${int(conflicts.length)} งวด` }),
    h('span', { text: 'API ยังส่งค่าที่ทีมล็อกไว้ ตรวจกับประกาศทางการแล้วเลือก: คงไว้ (ไม่ต้องทำอะไร) หรือปลดล็อกเพื่อใช้ค่าของต้นทาง' }),
    h('ul', { class: 'conflicts' }, conflicts.map((c) => h('li', null,
      h('a', { href: `#/lotteries/${encodeURIComponent(c.slug)}` }, flagImg(c.flag), h('span', { text: `${c.name} · ${dateTh(c.drawDate)}` })),
      h('span', { class: 'conflict-vals' },
        h('span', null, 'ล็อกไว้ ', h('strong', { class: 'num', text: pairText(c.number, c.bottom2) })),
        h('span', null, 'ต้นทาง ', h('strong', { class: 'num', text: pairText(c.sourceTop, c.sourceBottom ?? c.bottom2) }))),
      onUnlock ? h('button', { class: 'btn sm', type: 'button', on: { click: () => onUnlock(c) } }, icon('unlock'), 'ใช้ค่าของต้นทาง') : null))));
}

/** Telegram read a different number than we store (24 h, still open): someone should check which one is right. */
function telegramMismatchCallout(items) {
  return h('div', { class: 'callout warn' },
    h('strong', { text: `ผลที่ Telegram อ่านได้ไม่ตรงกับในระบบ ${int(items.length)} งวด` }),
    h('span', { text: 'ระบบยังใช้ค่าเดิม ตรวจกับประกาศทางการ ถ้าค่าในระบบผิด ให้แก้ผลที่หน้าหวยนั้น' }),
    h('ul', { class: 'conflicts' }, items.map((m) => h('li', null,
      h('a', { href: `#/lotteries/${encodeURIComponent(m.slug)}` }, flagImg(m.flag), h('span', { text: `${m.name} · ${dateTh(m.drawDate)}` })),
      h('span', { class: 'conflict-vals' },
        h('span', null, 'Telegram อ่านได้ ', h('strong', { class: 'num', text: pairText(m.topNumber, m.bottomNumber) })),
        h('span', null, 'ในระบบ ', h('strong', { class: 'num', text: pairText(m.storedTop, m.storedBottom) })))))));
}

function correctionsPage(ctx) {
  const page = Math.max(1, Number.parseInt(ctx.query.get('page'), 10) || 1);
  const conflictSlot = h('div');
  const slot = h('div', null, skeleton(6));
  renderShell(ctx, pageFrame({ title: 'การแก้ไขผล', sub: 'ทุกครั้งที่ตัวเลขเปลี่ยนหลังประกาศ' },
    conflictSlot,
    section({ title: 'ประวัติการแก้ไข', flush: true }, slot)));
  const loadConflicts = () => api('/conflicts').then(({ data }) => {
    if (!ctx.alive()) return;
    conflictSlot.replaceChildren(...nodes(data.length ? conflictsCallout(data, {
      onUnlock: isAdmin() ? (c) => unlockDialog({
        lottery: { slug: c.slug, name: c.name },
        draw: { drawDate: c.drawDate, number: c.number, bottom2: c.bottom2, sourceTop: c.sourceTop, sourceBottom: c.sourceBottom },
        onDone: () => route(),
      }) : null,
    }) : null));
  }).catch(() => {});
  loadConflicts();
  fill(slot, () => api(`/corrections?page=${page}&limit=50`), ({ data, meta }) => (data.length ? [
    // phones: one stacked item per change (the change itself must stay on screen)
    h('ul', { class: 'revs only-narrow pad' }, data.map((r) => h('li', null,
      h('a', { href: `#/lotteries/${encodeURIComponent(r.slug)}` }, flagImg(r.flag), h('span', { text: `${r.name} · ${dateTh(r.drawDate)}` })),
      change(r.oldTop, r.oldBottom, r.newTop, r.newBottom),
      h('span', { class: 't-sub', text: [dateTimeTh(r.at), originText(r), r.reason ? `เหตุผล: ${r.reason}` : null].filter(Boolean).join(' · ') })))),
    h('div', { class: 'table-wrap only-wide' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['เวลา', 'หวย', 'งวด', 'การเปลี่ยนแปลง', 'โดย'].map((c, i) => h('th', { scope: 'col', class: i === 4 ? 'hide-sm' : null, text: c })))),
      h('tbody', null, data.map((r) => h('tr', null,
        h('td', { class: 'nowrap', text: dateTimeTh(r.at) }),
        h('td', { class: 't-name' }, h('a', { href: `#/lotteries/${encodeURIComponent(r.slug)}` }, flagImg(r.flag), h('span', { text: r.name }))),
        h('td', { class: 'nowrap', text: dateTh(r.drawDate) }),
        h('td', null, change(r.oldTop, r.oldBottom, r.newTop, r.newBottom), r.reason ? h('span', { class: 't-sub', text: `เหตุผล: ${r.reason}` }) : null),
        h('td', { class: 'hide-sm', text: originText(r) })))))),
    pager({ page: meta.page, totalPages: meta.totalPages, total: meta.total, unit: 'ครั้ง', onPage: (p) => go(withQuery('/corrections', { page: p })) }),
  ] : empty('ยังไม่มีการแก้ไขผล', 'ถ้าเว็บต้นทางแก้เลขหลังประกาศ หรือทีมแก้ผลเอง รายการจะขึ้นที่นี่ พร้อมเลขเดิม เลขใหม่ และเหตุผล')));
}

// ---------- API keys ----------

function originsText(list) {
  return list.length ? list.join('\n') : '';
}
function parseOrigins(text) {
  return String(text ?? '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
}

function keyForm(k = null) {
  return [
    field('ชื่อ (เช่น ชื่อเว็บที่ใช้ key นี้)', input({ name: 'name', required: true, maxlength: 128, value: k?.name ?? '', autofocus: true })),
    field('เว็บที่อนุญาต (ไม่บังคับ)',
      h('textarea', { class: 'inp', name: 'origins', rows: 3, placeholder: 'https://example.com', text: originsText(k?.allowedOrigins ?? []) }),
      'ใส่บรรทัดละ 1 เว็บ ถ้าเว้นว่าง ทุกเว็บใช้ key นี้ได้ (แนะนำให้ใส่เมื่อเรียกจาก JavaScript ในหน้าเว็บ)'),
    field('จำกัดจำนวนครั้งต่อนาที (ไม่บังคับ)', input({ name: 'rpm', type: 'number', min: 1, max: 100000, inputmode: 'numeric', value: k?.rateLimitPerMin ?? '' }),
      'เว้นว่าง = ใช้ค่าเริ่มต้นของระบบ'),
  ];
}
const keyBody = (fd) => ({
  name: String(fd.get('name') ?? '').trim(),
  allowedOrigins: parseOrigins(fd.get('origins')),
  rateLimitPerMin: fd.get('rpm') ? Number(fd.get('rpm')) : null,
});

function createKeyDialog(onDone) {
  const form = h('form', { class: 'form', novalidate: true }, keyForm(), formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, 'สร้าง key')));
  const m = modal({ title: 'สร้าง API key', content: form });
  onSubmit(form, async (fd) => {
    const body = keyBody(fd);
    if (!body.name) throw new Error('ใส่ชื่อ key');
    const { data } = await api('/keys', { method: 'POST', body });
    m.close();
    revealDialog({
      title: 'สร้าง API key แล้ว',
      intro: `ส่ง key นี้ให้ผู้ดูแลเว็บ "${body.name}" ใช้ใน header x-api-key ทุกครั้งที่เรียก API`,
      items: [{ label: 'API key', value: data.key }],
      extra: h('pre', { class: 'code', text: apiExample('/v1/results/latest', data.key) }),
    });
    await onDone?.();
  });
}

function editKeyDialog(k, onDone) {
  const form = h('form', { class: 'form', novalidate: true }, keyForm(k), formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, 'บันทึก')));
  const m = modal({ title: `แก้ไข key ${k.prefix}…`, content: form });
  onSubmit(form, async (fd) => {
    const body = keyBody(fd);
    if (!body.name) throw new Error('ใส่ชื่อ key');
    await api(`/keys/${k.id}`, { method: 'PATCH', body });
    m.close();
    toast('บันทึกแล้ว มีผลกับการเรียก API ภายใน 1 นาที');
    await onDone();
  });
}

async function revokeKey(k, btn, onDone) {
  const ok = await confirmDialog(`ยกเลิก key "${k.name}" (${k.prefix}…)? เว็บที่ใช้ key นี้จะเรียก API ไม่ได้ภายใน 1 นาที และเปิดใช้กลับไม่ได้`, {
    title: 'ยกเลิก API key', confirm: 'ยกเลิก key นี้', danger: true,
  });
  if (!ok) return;
  busy(btn, true);
  try {
    await api(`/keys/${k.id}/revoke`, { method: 'POST' });
    toast('ยกเลิก key แล้ว');
    await onDone();
  } catch (err) {
    fail(err);
  } finally {
    busy(btn, false);
  }
}

function keysPage(ctx) {
  const showAll = ctx.query.get('all') === '1';
  const slot = h('div', null, skeleton(3));
  const reload = () => fill(slot, () => api('/keys'), render, { refresh: true });
  const render = ({ data }) => {
    const rows = data.filter((k) => showAll || k.isActive);
    if (!rows.length) {
      return empty(data.length ? 'ไม่มี key ที่ใช้งานอยู่' : 'ยังไม่มี API key',
        'สร้าง key ให้แต่ละเว็บที่จะดึงผลหวยไปแสดง แล้วยกเลิกได้ทุกเมื่อ',
        isAdmin() ? h('button', { class: 'btn primary', type: 'button', on: { click: () => createKeyDialog(reload) } }, icon('plus'), 'สร้าง key') : null);
    }
    return h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['ชื่อ', 'key', 'เว็บที่อนุญาต', 'จำกัด/นาที', 'การใช้งาน', 'สถานะ', isAdmin() ? '' : null]
        .filter((c) => c != null).map((c) => h('th', { scope: 'col', text: c })))),
      h('tbody', null, rows.map((k) => h('tr', { class: k.isActive ? null : 'is-off' },
        h('td', { class: 't-name' }, h('span', { text: k.name }), h('span', { class: 't-sub', text: `สร้าง ${dateTimeTh(k.createdAt)}` })),
        h('td', { class: 'nowrap' }, h('span', { class: 'mono', text: `${k.prefix}…` })),
        h('td', null, k.allowedOrigins.length ? k.allowedOrigins.map((o) => h('span', { class: 'tag mono', text: o })) : h('span', { class: 'muted', text: 'ทุกเว็บ' })),
        h('td', { class: 'num nowrap', text: k.rateLimitPerMin ? int(k.rateLimitPerMin) : 'ค่าเริ่มต้น' }),
        h('td', { class: 'nowrap' }, h('span', { class: 'num', text: `${int(k.requestCount)} ครั้ง` }),
          h('span', { class: 't-sub', text: k.lastUsedAt ? `ล่าสุด ${ago(k.lastUsedAt)}` : 'ยังไม่เคยใช้' })),
        h('td', null, k.isActive ? badge('ok', 'ใช้งาน') : badge('idle', 'ยกเลิกแล้ว')),
        isAdmin() ? h('td', null, k.isActive ? h('div', { class: 'row-actions' },
          h('button', { class: 'btn sm', type: 'button', on: { click: () => editKeyDialog(k, reload) } }, 'แก้ไข'),
          h('button', { class: 'btn sm danger', type: 'button', on: { click: (e) => revokeKey(k, e.currentTarget, reload) } }, 'ยกเลิก')) : null) : null)))));
  };
  renderShell(ctx, pageFrame({
    title: 'API keys', sub: 'key ของเว็บที่ดึงผลหวยไปแสดง',
    actions: isAdmin() ? h('button', { class: 'btn primary', type: 'button', on: { click: () => createKeyDialog(reload) } }, icon('plus'), 'สร้าง key') : null,
  },
  h('div', { class: 'chips', role: 'group', 'aria-label': 'แสดง key' },
    h('button', { class: 'chip', type: 'button', 'aria-pressed': String(!showAll), on: { click: () => go('/keys') } }, 'ใช้งานอยู่'),
    h('button', { class: 'chip', type: 'button', 'aria-pressed': String(showAll), on: { click: () => go('/keys?all=1') } }, 'ทั้งหมด')),
  h('section', { class: 'section flush' }, slot),
  section({ title: 'วิธีใช้ key' },
    h('p', { class: 'note', text: 'ส่ง key ทาง header x-api-key (แนะนำ) หรือต่อท้าย URL ด้วย ?api_key= ผลตอบกลับเป็น JSON รูปแบบ { ok, data, meta }' }),
    h('pre', { class: 'code', text: apiExample('/v1/results/latest') }),
    h('a', { class: 'btn sm', href: '/docs', target: '_blank', rel: 'noopener' }, 'ดูเอกสาร API ทั้งหมด ', icon('external')))));
  fill(slot, () => api('/keys'), render);
}

// ---------- scraper ----------

const POLL_STATS = (st) => (st ? `พบ ${int(st.draws)} ผล · ใหม่ ${int(st.inserted)}${st.corrected ? ` · ต้นทางแก้ผล ${int(st.corrected)}` : ''}${st.skipped ? ` · ยังไม่ครบ (ข้าม) ${int(st.skipped)}` : ''}` : '–');
const HISTORY_STATS = (st) => (st ? `${int(st.lotteries)} หวย · ${int(st.pages)} หน้า · ผลใหม่ ${int(st.inserted)} · ต้นทางแก้ผล ${int(st.corrected ?? 0)} · ผิดพลาด ${int(st.errors?.length ?? st.errors ?? 0)}` : '–');


/** Who fetches from the source right now and what it is doing (published by the worker's heartbeat). */
function workerState(sc, source, lastPollAgeSec) {
  if (!sc?.active && lastPollAgeSec !== null && lastPollAgeSec <= source.staleAfterSec) {
    return h('div', { class: 'callout' },
      h('strong', { text: 'มีเครื่องดึงผลอยู่ แต่ไม่ได้แจ้งสถานะ' }),
      h('span', { text: 'น่าจะเป็น server ที่ยังไม่ได้รีสตาร์ทหลังอัปเดต รีสตาร์ทเพื่อเปิดการดึงแบบใหม่: ดึงตามเวลาออกผล สุ่มระยะห่าง หยุดเองเมื่อต้นทางเตือน และดึงเครื่องเดียว' }));
  }
  if (!sc?.active) {
    return h('div', { class: 'callout warn' },
      h('strong', { text: 'ตอนนี้ไม่มีเครื่องไหนดึงข้อมูล' }),
      h('span', { text: sc ? `เครื่องล่าสุด (${sc.holder}) หายไปตั้งแต่ ${dateTimeTh(sc.updatedAt)} ตรวจว่า server ยังทำงานอยู่ (ROLE=all หรือ worker)` : 'เปิด server ด้วย ROLE=all หรือ ROLE=worker เพื่อเริ่มดึงผล' }));
  }
  const pause = pauseCallout(sc.source);
  const paused = pause !== null;
  const mode = sc.poll?.mode === 'due'
    ? badge('info', `รอผล ${int(sc.poll.due)} หวย · ดึงทุก 60–90 วินาที`)
    : badge('ok', 'ไม่มีหวยรอผล · รอถึงเวลาออกผลถัดไป');
  return nodes(
    pause ?? recoveryNote(sc.recovery),
    kvList([
      ['เครื่องที่ดึงข้อมูล', h('span', { class: 'mono', text: sc.holder })],
      ['ตอนนี้', paused ? badge('err', 'หยุดพักตามที่ต้นทางขอ') : mode],
      ['ดึงผลรอบถัดไป', paused ? '–' : `${inTime(sc.poll?.nextAt)}${sc.poll?.nextAt ? ` (${clockTh(sc.poll.nextAt)} น.)` : ''}`],
      sc.poll?.nextDrawAt ? ['หวยออกผลถัดไป', `${clockTh(sc.poll.nextDrawAt)} น.`] : null,
      ['ตรวจผลย้อนหลังรอบถัดไป', sc.history?.running ? badge('info', 'กำลังตรวจ') : `${inTime(sc.history?.nextAt)}${sc.history?.nextAt ? ` (${clockTh(sc.history.nextAt)} น.)` : ''}`],
    ]),
    h('p', { class: 'note', text: `ไม่ได้ดึงตามเวลาตายตัว ระบบดึงถี่เฉพาะช่วงที่หวยใกล้ออกผล ช่วงอื่นห่างสุดประมาณ ${int(source.idlePollIntervalSec / 60)}–${int((source.idlePollIntervalSec * 1.5) / 60)} นาที และสุ่มระยะห่างทุกครั้ง ถ้าเปิด server หลายเครื่อง จะมีแค่เครื่องเดียวที่ดึงข้อมูล` }));
}

const TG_STATUS = {
  inserted: ['ok', 'บันทึกแล้ว'], confirmed: ['ok', 'ตรงกับที่มี'], read: ['info', 'อ่านได้'], mismatch: ['err', 'ไม่ตรง'], skipped: ['idle', 'ข้าม'],
};

/** The Telegram results group: setup steps until configured, then connection, mode, today's outcomes and the latest posts. */
function telegramSection(t) {
  if (!t?.configured) {
    return section({ title: 'ช่องทางสำรอง (Telegram)', sub: 'ยังไม่ได้ตั้งค่า' },
      h('p', { class: 'note', text: 'อ่านผลจากรูปที่ช่อง Telegram โพสต์ ใช้เติมผลที่ยังไม่มีตอนเว็บต้นทางหยุดพัก ตั้งค่าครั้งเดียวบน server:' }),
      h('ol', { class: 'steps' }, [
        ['บัญชีระบบ', 'สร้าง api_id / api_hash ด้วยบัญชี Telegram ของระบบที่ my.telegram.org แล้วใส่ TG_API_ID, TG_API_HASH และ TG_SOURCE_CHANNEL ใน .env'],
        ['ล็อกอิน', 'รัน npm run tg:login แล้วใส่เบอร์และรหัสที่ Telegram ส่งมา'],
        ['สร้างกลุ่ม', 'รัน npm run tg:setup ระบบจะสร้างกลุ่มและให้ลิงก์เชิญทีม'],
        ['ทดสอบ', 'รัน npm run tg:check -- --days 3 เพื่อเทียบผลย้อนหลังกับที่มีในระบบ'],
        ['เปิดใช้', 'ถ้าผลตรงดี ตั้ง TG_FILL_IN=true แล้ว restart'],
      ].map(([title, body]) => h('li', null, h('div', null, h('span', { class: 'step-title', text: title }), h('span', { class: 'step-body', text: body }))))),
      t?.state?.problem ? h('p', { class: 'muted small', text: t.state.problem } ) : null);
  }
  const s = t.state ?? {};
  const today = t.today ?? {};
  const counts = [['บันทึกแล้ว', today.inserted], ['ตรงกับที่มี', today.confirmed], ['อ่านได้ (ยังไม่บันทึก)', today.read], ['ไม่ตรง', today.mismatch], ['ข้าม', today.skipped]]
    .filter(([, n]) => n).map(([label, n]) => `${label} ${int(n)}`).join(' · ') || 'ยังไม่มีโพสต์วันนี้';
  return section({ title: 'ช่องทางสำรอง (Telegram)', sub: 'อ่านผลจากรูปในกลุ่มรับผล' },
    h('div', { class: 'health' },
      s.connected ? badge('ok', 'เชื่อมต่ออยู่') : badge('wait', 'ยังไม่เชื่อมต่อ'),
      t.fillIn ? badge('ok', 'บันทึกผลที่ยังไม่มีให้อัตโนมัติ') : badge('info', 'อ่านอย่างเดียว ยังไม่บันทึก')),
    s.lastError ? h('p', { class: 'callout err', text: `ข้อผิดพลาดล่าสุด: ${s.lastError}` }) : null,
    kvList([
      ['โพสต์ล่าสุด', t.today?.lastPostAt ? `${dateTimeTh(t.today.lastPostAt)} (${ago(t.today.lastPostAt)})` : 'ยังไม่มี'],
      ['วันนี้', counts],
    ]),
    t.recent?.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['เวลา', 'หวย', 'ผลที่อ่านได้', 'สถานะ'].map((c) => h('th', { scope: 'col', text: c })))),
      h('tbody', null, t.recent.map((r) => {
        const [kind, label] = TG_STATUS[r.status] ?? ['idle', r.status];
        return h('tr', null,
          h('td', { class: 'nowrap', text: timeTh(r.postedAt) }),
          h('td', null, h('span', { text: r.name ?? '–' }), r.drawDate ? h('span', { class: 't-sub', text: dateTh(r.drawDate) }) : null),
          h('td', { class: 'numcell', text: r.topNumber ? pairText(r.topNumber, r.bottomNumber) : '–' }),
          h('td', null, badge(kind, label),
            r.status === 'mismatch' ? h('span', { class: 't-sub', text: `ในระบบ ${pairText(r.storedTop, r.storedBottom)}` }) : null,
            r.reason ? h('span', { class: 't-sub', text: r.reason }) : null));
      })))) : null,
    h('p', { class: 'note', text: 'ผลจาก Telegram เติมเฉพาะงวดที่ยังไม่มี ไม่เขียนทับของเดิม ถ้าเว็บต้นทางกลับมาแล้วเลขต่างกัน ระบบใช้ของเว็บต้นทางและบันทึกในหน้า "การแก้ไขผล"' }));
}

function scraperPage(ctx) {
  const slot = h('div', { class: 'stack' }, skeleton(4));
  const render = ({ data }) => {
    const jobs = Object.fromEntries(data.jobs.map((j) => [j.job, j]));
    const poll = jobs['poll-latest'];
    const hist = jobs['sync-history'];
    const ageSec = poll?.lastSuccessAt ? (Date.now() - new Date(poll.lastSuccessAt)) / 1000 : null;
    const when = (iso) => (iso ? `${dateTimeTh(iso)} (${ago(iso)})` : 'ยังไม่เคย');
    return [
      section({ title: 'สถานะ' }, healthLine(poll?.lastSuccessAt ?? null, ageSec !== null && ageSec <= data.source.staleAfterSec ? 'ok' : 'degraded'),
        h('p', { class: 'note', text: 'ระบบอ่านผลจากหน้าเว็บสาธารณะของเว็บต้นทาง ถ้าเว็บต้นทางเปลี่ยนหน้าตา ระบบจะหยุดเขียนข้อมูลและแจ้งข้อผิดพลาดที่นี่' })),
      section({ title: 'การดึงข้อมูลตอนนี้' }, workerState(data.scraper, data.source, ageSec)),
      telegramSection(data.telegram),
      section({ title: 'ดึงผลวันนี้', sub: 'ตามเวลาออกผลของแต่ละหวย' }, kvList([
        ['สำเร็จล่าสุด', when(poll?.lastSuccessAt)],
        ['ผลรอบล่าสุด', POLL_STATS(poll?.lastStats)],
      ]), openError(poll)),
      section({ title: 'ดึงผลย้อนหลังและตรวจการแก้ผล', sub: `ประมาณทุก ${int(data.source.historyIntervalHours)} ชั่วโมง` }, kvList([
        ['ประวัติครบแล้ว', `${int(data.counts.historySynced)} จาก ${int(data.counts.total)} หวย`],
        ['สำเร็จล่าสุด', when(hist?.lastSuccessAt)],
        ['ผลรอบล่าสุด', HISTORY_STATS(hist?.lastStats)],
      ]), openError(hist)),
    ];
  };
  renderShell(ctx, pageFrame({ title: 'ตัวดึงข้อมูล', sub: 'สถานะการดึงผลจากเว็บต้นทาง' }, slot));
  fill(slot, () => api('/jobs'), render);
  ctx.every(30_000, () => fill(slot, () => api('/jobs'), render, { refresh: true }));
}

// ---------- users ----------

const signInItems = (email, password) => [
  { label: 'หน้าเข้าสู่ระบบ', value: `${apiBase()}/admin` },
  { label: 'อีเมล', value: email },
  { label: 'รหัสผ่านชั่วคราว', value: password },
];
const roleSelect = (value = 'viewer') => h('select', { class: 'inp', name: 'role' },
  Object.entries(ROLE_LABEL).map(([v, label]) => h('option', { value: v, selected: v === value, text: label })));

function addUserDialog(onDone) {
  const form = h('form', { class: 'form', novalidate: true },
    field('อีเมล', input({ name: 'email', type: 'email', required: true, autofocus: true })),
    field('ชื่อ', input({ name: 'name', required: true, maxlength: 150 })),
    field('สิทธิ์', roleSelect(), 'ดูอย่างเดียว: เห็นทุกหน้ายกเว้นผู้ใช้ แต่แก้ไขอะไรไม่ได้'),
    formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, 'เพิ่มผู้ใช้')));
  const m = modal({ title: 'เพิ่มผู้ใช้', content: form });
  onSubmit(form, async (fd) => {
    const { data } = await api('/users', { method: 'POST', body: { email: fd.get('email'), name: fd.get('name'), role: fd.get('role') } });
    m.close();
    revealDialog({
      title: 'เพิ่มผู้ใช้แล้ว',
      intro: `ส่งข้อมูลนี้ให้ ${data.user.name} เขาต้องตั้งรหัสผ่านใหม่ตอนเข้าสู่ระบบครั้งแรก`,
      items: signInItems(data.user.email, data.password),
    });
    await onDone();
  });
}

function editUserDialog(u, onDone) {
  const active = h('input', { type: 'checkbox', name: 'active', checked: u.isActive });
  const form = h('form', { class: 'form', novalidate: true },
    field('ชื่อ', input({ name: 'name', required: true, maxlength: 150, value: u.name })),
    field('สิทธิ์', roleSelect(u.role)),
    h('label', { class: 'check' }, active, h('span', null, 'เปิดใช้งานบัญชีนี้', h('span', { class: 't-sub muted', text: 'ปิดแล้วเข้าสู่ระบบไม่ได้จนกว่าจะเปิดอีกครั้ง' }))),
    formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, 'บันทึก')));
  const m = modal({ title: `แก้ไข ${u.name}`, content: form });
  onSubmit(form, async (fd) => {
    await api(`/users/${u.id}`, { method: 'PATCH', body: { name: String(fd.get('name')).trim(), role: fd.get('role'), isActive: active.checked } });
    m.close();
    toast('บันทึกแล้ว');
    await onDone();
  });
}

async function resetPassword(u, onDone) {
  if (!(await confirmDialog(`ออกรหัสผ่านชั่วคราวใหม่ให้ ${u.name}? รหัสเดิมใช้ไม่ได้ทันที และเขาจะถูกออกจากระบบทุกเครื่อง`, { title: 'รีเซ็ตรหัสผ่าน', confirm: 'รีเซ็ตรหัสผ่าน' }))) return;
  try {
    const { data } = await api(`/users/${u.id}/reset-password`, { method: 'POST' });
    revealDialog({ title: 'รหัสผ่านชั่วคราวใหม่', intro: `ส่งข้อมูลนี้ให้ ${u.name}`, items: signInItems(u.email, data.password) });
    await onDone();
  } catch (err) {
    fail(err);
  }
}

async function resetTotp(u, onDone) {
  if (!(await confirmDialog(`ล้าง 2FA ของ ${u.name}? ใช้เมื่อเขาทำมือถือหาย เขาจะเข้าสู่ระบบด้วยรหัสผ่านอย่างเดียวจนกว่าจะเปิด 2FA ใหม่`, { title: 'ล้าง 2FA', confirm: 'ล้าง 2FA', danger: true }))) return;
  try {
    await api(`/users/${u.id}/reset-totp`, { method: 'POST' });
    toast('ล้าง 2FA แล้ว');
    await onDone();
  } catch (err) {
    fail(err);
  }
}

function usersPage(ctx) {
  const slot = h('div', null, skeleton(3));
  const reload = () => fill(slot, () => api('/users'), render, { refresh: true });
  const render = ({ data }) => h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
    h('thead', null, h('tr', null, ['ผู้ใช้', 'สิทธิ์', '2FA', 'เข้าสู่ระบบล่าสุด', 'สถานะ', ''].map((c) => h('th', { scope: 'col', text: c })))),
    h('tbody', null, data.map((u) => h('tr', { class: u.isActive ? null : 'is-off' },
      h('td', { class: 't-name' }, h('span', { text: u.id === S.me.user.id ? `${u.name} (คุณ)` : u.name }), h('span', { class: 't-sub', text: u.email })),
      h('td', { class: 'nowrap', text: ROLE_LABEL[u.role] ?? u.role }),
      h('td', null, u.totpEnabled ? badge('ok', 'เปิด') : badge('idle', 'ปิด')),
      h('td', { class: 'nowrap', text: u.lastLoginAt ? dateTimeTh(u.lastLoginAt) : 'ยังไม่เคย' }),
      h('td', null, !u.isActive ? badge('idle', 'ปิดใช้งาน') : u.mustChangePassword ? badge('wait', 'รอตั้งรหัสผ่าน') : badge('ok', 'ใช้งาน')),
      h('td', null, h('div', { class: 'row-actions' },
        h('button', { class: 'btn sm', type: 'button', on: { click: () => editUserDialog(u, reload) } }, 'แก้ไข'),
        u.id !== S.me.user.id ? h('button', { class: 'btn sm', type: 'button', on: { click: () => resetPassword(u, reload) } }, 'รีเซ็ตรหัสผ่าน') : null,
        u.totpEnabled && u.id !== S.me.user.id ? h('button', { class: 'btn sm danger', type: 'button', on: { click: () => resetTotp(u, reload) } }, 'ล้าง 2FA') : null)))))));
  renderShell(ctx, pageFrame({
    title: 'ผู้ใช้', sub: 'ทีมที่เข้าหน้านี้ได้',
    actions: h('button', { class: 'btn primary', type: 'button', on: { click: () => addUserDialog(reload) } }, icon('plus'), 'เพิ่มผู้ใช้'),
  }, h('section', { class: 'section flush' }, slot)));
  fill(slot, () => api('/users'), render);
}

// ---------- change log ----------

const ACTIONS = {
  login: 'เข้าสู่ระบบ', 'login.failed': 'เข้าสู่ระบบไม่สำเร็จ', 'login.locked': 'บัญชีถูกล็อกชั่วคราว', 'login.mfa_failed': 'รหัส 2FA ไม่ถูกต้อง',
  'me.password': 'เปลี่ยนรหัสผ่าน', 'me.totp_enable': 'เปิด 2FA', 'me.totp_disable': 'ปิด 2FA',
  'key.create': 'สร้าง API key', 'key.update': 'แก้ไข API key', 'key.revoke': 'ยกเลิก API key',
  'user.create': 'เพิ่มผู้ใช้', 'user.update': 'แก้ไขผู้ใช้', 'user.reset_password': 'รีเซ็ตรหัสผ่าน', 'user.reset_totp': 'ล้าง 2FA',
  'login.recovery_code': 'เข้าระบบด้วยรหัสสำรอง', 'me.recovery_codes': 'สร้างรหัสสำรองใหม่',
  'draw.corrected': 'เว็บต้นทางแก้ผล', 'draw.conflict': 'ผลที่ล็อกไม่ตรงกับต้นทาง', 'draw.override': 'แก้ผลและล็อก', 'draw.lock': 'ล็อกผล',
  'draw.unlock': 'ปลดล็อกผล', 'draw.telegram': 'เติมผลจาก Telegram', 'draw.telegram_mismatch': 'Telegram อ่านได้ไม่ตรงกับในระบบ',
};
const FIELDS = { name: 'ชื่อ', role: 'สิทธิ์', isActive: 'สถานะ', allowedOrigins: 'เว็บที่อนุญาต', rateLimitPerMin: 'จำกัด/นาที' };
function showValue(field, v) {
  if (field === 'role') return ROLE_LABEL[v] ?? v;
  if (field === 'isActive') return v ? 'ใช้งาน' : 'ปิดใช้งาน';
  if (field === 'allowedOrigins') return v?.length ? v.join(', ') : 'ทุกเว็บ';
  if (field === 'rateLimitPerMin') return v == null ? 'ค่าเริ่มต้น' : int(v);
  return String(v ?? '–');
}
const pairOf = (v) => (v && typeof v === 'object' && 'top' in v ? pairText(v.top, v.bottom) : null);
function changesText(details) {
  if (!details || typeof details !== 'object') return null;
  if ('to' in details && pairOf(details.to)) {
    return [`${pairOf(details.from) ?? 'ไม่มีผล'} → ${pairOf(details.to)}`, details.reason ? `เหตุผล: ${details.reason}` : null].filter(Boolean).join(' · ');
  }
  if (pairOf(details.locked)) return `ล็อกไว้ ${pairOf(details.locked)} · ต้นทาง ${pairOf(details.source)}`;
  if (pairOf(details.read)) return `Telegram อ่านได้ ${pairOf(details.read)} · ในระบบ ${pairOf(details.stored)}`;
  if (typeof details.left === 'number') return `เหลือรหัสสำรอง ${int(details.left)}`;
  const parts = Object.entries(details).filter(([k, v]) => FIELDS[k] && Array.isArray(v)).map(([k, [from, to]]) => `${FIELDS[k]}: ${showValue(k, from)} → ${showValue(k, to)}`);
  if (details.role && !Array.isArray(details.role)) parts.push(`สิทธิ์: ${showValue('role', details.role)}`);
  return parts.length ? parts.join(' · ') : null;
}

function logsPage(ctx) {
  const page = Math.max(1, Number.parseInt(ctx.query.get('page'), 10) || 1);
  const slot = h('div', null, skeleton(6));
  renderShell(ctx, pageFrame({ title: 'บันทึกการเปลี่ยนแปลง', sub: 'ใครทำอะไร เมื่อไร' }, h('section', { class: 'section flush' }, slot)));
  fill(slot, () => api(`/audit?page=${page}&limit=50`), ({ data, meta }) => (data.length ? [
    h('div', { class: 'table-wrap' }, h('table', { class: 'table log-table' },
      h('thead', null, h('tr', null, ['เวลา', 'ผู้ทำ', 'รายการ', 'รายละเอียด', 'IP'].map((c, i) => h('th', { scope: 'col', class: i === 4 ? 'hide-sm' : null, text: c })))),
      h('tbody', null, data.map((r) => h('tr', null,
        h('td', { class: 'nowrap', text: dateTimeTh(r.at) }),
        h('td', null, h('span', { class: 'mono', text: r.actorLabel ?? 'ระบบ' })),
        h('td', { class: 'nowrap', text: ACTIONS[r.action] ?? r.action }),
        h('td', null, r.target ? h('span', { text: r.target }) : null, changesText(r.details) ? h('span', { class: 't-sub', text: changesText(r.details) }) : null),
        h('td', { class: 'hide-sm' }, h('span', { class: 'mono muted', text: r.ip ?? '–' }))))))),
    pager({ page: meta.page, totalPages: meta.totalPages, total: meta.total, unit: 'รายการ', onPage: (p) => go(withQuery('/logs', { page: p })) }),
  ] : empty('ยังไม่มีรายการ', 'การเข้าสู่ระบบและการเปลี่ยนแปลงทุกอย่างในหน้านี้จะถูกบันทึกไว้ที่นี่')));
}

// ---------- my account ----------

function totpSetup(onDone) {
  const wrap = h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'กำลังสร้างรหัส…' }));
  api('/me/totp/setup', { method: 'POST' }).then(({ data }) => {
    const code = codeInput();
    const form = h('form', { class: 'form', novalidate: true }, field('รหัส 6 หลักที่แอปแสดง', code), formMsg(),
      h('button', { class: 'btn primary', type: 'submit' }, 'เปิดใช้ 2FA'));
    onSubmit(form, async (fd) => {
      const { data: enabled } = await api('/me/totp/enable', { method: 'POST', body: { code: fd.get('code') } });
      toast('เปิดใช้ 2FA แล้ว');
      await onDone(enabled.recoveryCodes);
    });
    wrap.replaceChildren(h('ol', { class: 'steps' },
      h('li', null, h('div', null, h('span', { class: 'step-title', text: 'ติดตั้งแอป Authenticator' }),
        h('span', { class: 'step-body', text: 'เช่น Google Authenticator, Microsoft Authenticator, 1Password หรือ Authy' }))),
      h('li', null, h('div', null, h('span', { class: 'step-title', text: 'สแกน QR นี้ในแอป' }),
        h('img', { class: 'totp-qr', src: data.qr, alt: 'QR สำหรับตั้งค่า 2FA', width: 200, height: 200 }),
        h('span', { class: 'step-body', text: 'สแกนไม่ได้? ใส่รหัสนี้ในแอปแทน' }),
        secretBox('รหัสตั้งค่า', data.secret, data.secret.replace(/(.{4})/g, '$1 ').trim()))),
      h('li', null, h('div', null, h('span', { class: 'step-title', text: 'ใส่รหัส 6 หลักเพื่อยืนยัน' }), form))));
    code.focus();
  }).catch((err) => {
    if (!err.handled) wrap.replaceChildren(h('p', { class: 'callout err', text: err.message }));
  });
  return wrap;
}

async function refreshMe() {
  const r = await api('/me');
  S.me = r.data;
  session.csrf = r.data.csrf;
}

/** A password-confirmed action inside the 2FA section. */
function passwordAction({ title, button, danger = false, run }) {
  const form = h('form', { class: 'form', novalidate: true },
    h('h3', { text: title }),
    field('รหัสผ่านของคุณ (เพื่อยืนยัน)', input({ name: 'password', type: 'password', autocomplete: 'current-password', required: true })), formMsg(),
    h('button', { class: `btn ${danger ? 'danger' : ''}`, type: 'submit' }, button));
  onSubmit(form, (fd) => run(fd.get('password')));
  return form;
}

function accountPage(ctx) {
  const u = S.me.user;
  const totpSlot = h('div', { class: 'stack' });
  const drawTotp = () => {
    if (S.me.user.totpEnabled) {
      const left = S.me.recoveryCodesLeft ?? 0;
      const newCodes = passwordAction({
        title: 'สร้างรหัสสำรองชุดใหม่ (ชุดเดิมใช้ไม่ได้ทันที)', button: 'สร้างรหัสสำรองชุดใหม่',
        run: async (password) => {
          const { data } = await api('/me/recovery-codes', { method: 'POST', body: { password } });
          await refreshMe();
          recoveryCodesDialog(data.recoveryCodes);
          drawTotp();
        },
      });
      const off = S.me.user.mfaEnforced
        ? h('p', { class: 'note', text: 'บัญชี admin ต้องเปิด 2FA ไว้เสมอ ถ้ามือถือหายและไม่มีรหัสสำรอง ให้ admin อีกคนล้าง 2FA ให้ในหน้าผู้ใช้ หรือรัน npm run admin -- reset-2fa ที่ server' })
        : passwordAction({
          title: 'ปิด 2FA', button: 'ปิด 2FA', danger: true,
          run: async (password) => {
            await api('/me/totp/disable', { method: 'POST', body: { password } });
            await refreshMe();
            toast('ปิด 2FA แล้ว');
            drawTotp();
          },
        });
      totpSlot.replaceChildren(...nodes(
        h('div', { class: 'health' }, badge('ok', 'เปิดอยู่'), h('span', { text: 'ทุกครั้งที่เข้าสู่ระบบต้องใส่รหัสจากแอปในมือถือ' })),
        h('div', { class: `callout ${left <= 3 ? 'warn' : ''}` },
          h('strong', { text: `รหัสสำรองเหลือ ${int(left)} จาก 10` }),
          h('span', { text: left <= 3 ? 'เหลือน้อยแล้ว สร้างชุดใหม่เก็บไว้ก่อนจะหมด' : 'ใช้แทนรหัสจากแอปได้ครั้งละ 1 รหัส เมื่อมือถือหายหรือเปลี่ยนเครื่อง' })),
        newCodes,
        off));
    } else {
      totpSlot.replaceChildren(
        h('div', { class: 'health' }, badge('wait', 'ยังไม่เปิด'), h('span', { text: 'แนะนำให้เปิด เพื่อป้องกันกรณีรหัสผ่านรั่ว' })),
        h('button', {
          class: 'btn primary', type: 'button',
          on: { click: () => totpSlot.replaceChildren(totpSetup(async (codes) => { await refreshMe(); drawTotp(); recoveryCodesDialog(codes); })) },
        }, icon('shield'), 'เปิดใช้ 2FA'));
    }
  };
  renderShell(ctx, pageFrame({ title: 'บัญชีของฉัน' },
    h('div', { class: 'split' },
      h('div', { class: 'stack' },
        section({ title: 'เปลี่ยนรหัสผ่าน' }, passwordForm({ onDone: () => toast('เปลี่ยนรหัสผ่านแล้ว เครื่องอื่นถูกออกจากระบบ') })),
        section({ title: 'ยืนยันตัวตน 2 ขั้นตอน (2FA)' }, totpSlot)),
      section({ title: 'ข้อมูลบัญชี' }, kvList([['ชื่อ', u.name], ['อีเมล', u.email], ['สิทธิ์', ROLE_LABEL[u.role] ?? u.role]])))));
  drawTotp();
}

boot();
