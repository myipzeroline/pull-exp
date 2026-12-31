// zeroLotto admin console (single page, no dependencies). The server checks every permission again;
// the UI only hides what a user cannot do.
import {
  $root, h, nodes, api, session, toast, fail, busy, copy, icon, modal, confirmDialog, revealDialog, secretBox, onSubmit, field,
  input, formMsg, pageFrame, section, skeleton, empty, errorBox, fill, dropdown, badge, notify, dateTh, dateLongTh, dateTimeTh, clockTh, timeTh, int,
  ago, todayKey, dayKey, shiftDay, safeHref,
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
  ['/receiver', 'รับผล', 'activity', 'system'],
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
  ['/receiver', receiverPage],
  ['/scraper', () => go('/receiver')], // old bookmarks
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
      if (path !== '/') watchChanges(ctx);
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
      meta ? h('span', { class: 'res-meta', text: meta }) : null),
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

/** Fresh while new results keep arriving (the newest within 150 min). */
function healthLine({ status, lastResultAt }) {
  const ok = status === 'ok';
  const text = lastResultAt
    ? `ผลล่าสุดเข้าระบบ ${ago(lastResultAt)}${ok ? '' : ' ตรวจสถานะที่หน้า "รับผล"'}`
    : 'ยังไม่มีผลใหม่ตั้งแต่เมื่อวาน ตรวจสถานะที่หน้า "รับผล"';
  return h('div', { class: 'health' }, badge(ok ? 'ok' : 'wait', ok ? 'ทำงานปกติ' : 'ข้อมูลอาจไม่อัปเดต'), h('span', { class: 'health-text', text }));
}

/** What keeps results from arriving, if anything: no setup, no worker, or no Telegram connection. */
function receiverProblem(worker, t, { setupLink = false } = {}) {
  if (!t?.configured) {
    return setupLink ? h('div', { class: 'callout warn' }, h('strong', { text: 'ยังไม่ได้ตั้งค่าการรับผลจาก Telegram' }),
      h('span', null, 'ดูขั้นตอนที่หน้า ', h('a', { href: '#/receiver' }, 'รับผล'))) : null;
  }
  if (!worker?.active) {
    return h('div', { class: 'callout warn' },
      h('strong', { text: 'ตอนนี้ไม่มีเครื่องไหนรับผล' }),
      h('span', { text: worker
        ? `เครื่องล่าสุด (${worker.holder}) หยุดแจ้งสถานะตั้งแต่ ${dateTimeTh(worker.updatedAt)} ตรวจว่า server ยังทำงานอยู่ (ROLE=all หรือ worker)`
        : 'เปิด server ด้วย ROLE=all หรือ ROLE=worker เพื่อเริ่มรับผล' }));
  }
  const st = t.state ?? {};
  if (st.connected) return null;
  return h('div', { class: 'callout warn' },
    h('strong', { text: 'ยังเชื่อมต่อ Telegram ไม่ได้' }),
    h('span', { text: st.problem ?? (st.lastError ? `${st.lastError} ระบบจะลองใหม่เองทุก 10 นาที` : 'ระบบจะลองเชื่อมต่อใหม่เองทุก 10 นาที') }));
}

// ---------- corrections: shared pieces ----------

const pairText = (top, bottom) => `${top} · ล่าง ${bottom}`;
/** 3 digits that became the full number (same 3 ตัวบน and 2 ตัวล่าง): nothing was wrong, the number got complete. */
const isCompletion = (oldTop, oldBottom, newTop, newBottom) => newTop?.length > oldTop?.length && newTop.endsWith(oldTop) && oldBottom === newBottom;
/** "999999 · ล่าง 11 → 605203 · ล่าง 01": the old value struck through, the new one strong (a completion is not struck). */
const change = (oldTop, oldBottom, newTop, newBottom) => h('span', { class: 'chg' },
  isCompletion(oldTop, oldBottom, newTop, newBottom)
    ? h('span', { class: 'chg-was', text: pairText(oldTop, oldBottom) })
    : h('s', { text: pairText(oldTop, oldBottom) }),
  icon('arrow'), h('strong', { text: pairText(newTop, newBottom) }));
const ORIGIN = { source: 'ระบบอัปเดตผล', manual: 'แก้โดยทีม', unlock: 'ยกเลิกการแก้ของทีม', telegram: 'ระบบแก้ผลจาก Telegram' };
const originText = (r) => {
  if (r.origin === 'source') return ORIGIN.source;
  if (r.origin === 'telegram' && isCompletion(r.oldTop, r.oldBottom, r.newTop, r.newBottom)) return 'ระบบเติมเลขเต็มจาก Telegram';
  return `${ORIGIN[r.origin] ?? r.origin}${r.actorLabel ? ` · ${r.actorLabel}` : ''}`;
};

// ---------- notices: what changed while the console is open (top right) ----------

const SEEN_KEY = 'zl-seen-events';
const FIRST_LOOK_MS = 10 * 60_000; // signing in shows what happened in the last 10 minutes
let seenEvents = null;

/** The overview's data as events a person should hear about: { key, at, group, name, kind, chip, title, text, href }. */
function eventsOf(data) {
  const lottery = (slug) => `#/lotteries/${encodeURIComponent(slug)}`;
  const out = [];
  for (const r of data.corrections ?? []) {
    if (r.origin === 'manual' && r.actorLabel === S.me?.user?.email) continue; // your own change: you know
    const filled = isCompletion(r.oldTop, r.oldBottom, r.newTop, r.newBottom);
    const [group, kind, chip] = filled ? ['complete', 'ok', 'เติมเลขเต็ม']
      : r.origin === 'telegram' ? ['correct', 'wait', 'ระบบแก้ผล'] : ['team', 'info', 'ทีมแก้ผล'];
    out.push({
      key: `rev:${r.id}`, at: Date.parse(r.at), group, name: r.name, kind, chip, title: `${r.name} · ${dateTh(r.drawDate)}`,
      text: `${pairText(r.oldTop, r.oldBottom)} → ${pairText(r.newTop, r.newBottom)}${group === 'team' && r.actorLabel ? ` · ${r.actorLabel}` : ''}`,
      href: lottery(r.slug),
    });
  }
  for (const m of data.telegramMismatches ?? []) {
    out.push({
      key: `mm:${m.slug}|${m.drawDate}|${m.topNumber}|${m.bottomNumber}`, at: Date.parse(m.postedAt), group: 'mismatch', name: m.name,
      kind: 'err', chip: 'ไม่ตรง', title: `${m.name} · ${dateTh(m.drawDate)}`,
      text: `อ่านจากรูป ${pairText(m.topNumber, m.bottomNumber)} · ในระบบ ${pairText(m.storedTop, m.storedBottom)}`, href: '#/',
    });
  }
  for (const i of data.overdue?.items ?? []) {
    out.push({
      key: `od:${i.slug}|${i.drawDate}`, at: Date.parse(i.dueAt) + 30 * 60_000, group: 'overdue', name: i.name,
      kind: 'wait', chip: 'ยังไม่มีผล', title: `${i.name} · ${dateTh(i.drawDate)}`,
      text: `ออกผล ${i.drawTime} น. · เลยมา ${lateText(i.lateMin)}`, href: lottery(i.slug),
    });
  }
  return out;
}

/** Notify what is new since the last look (kept for the browser session); several of a kind become one notice. */
function noticeChanges(data) {
  let firstLook = false;
  if (!seenEvents) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? 'null');
      seenEvents = saved ? new Set(saved) : null;
    } catch { seenEvents = null; }
    if (!seenEvents) {
      seenEvents = new Set();
      firstLook = true;
    }
  }
  const events = eventsOf(data);
  const fresh = events.filter((e) => !seenEvents.has(e.key) && (!firstLook || Date.now() - e.at <= FIRST_LOOK_MS));
  for (const e of events) seenEvents.add(e.key);
  try { sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seenEvents].slice(-500))); } catch { /* private mode: in memory only */ }
  const groups = new Map();
  for (const e of fresh) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  // one notice per event, or one per kind when there are more than 2 of it; oldest first (the newest ends on top)
  const planned = [];
  for (const [group, list] of groups) {
    if (list.length <= 2) {
      planned.push(...list.map((e) => ({ ...e, count: 1 })));
      continue;
    }
    const names = list.slice(0, 3).map((e) => e.name).join(', ');
    planned.push({
      kind: list[0].kind, chip: list[0].chip, title: `${list[0].chip} ${int(list.length)} งวด`, count: list.length, at: Math.max(...list.map((e) => e.at)),
      text: list.length > 3 ? `${names} และอีก ${int(list.length - 3)} งวด` : names,
      href: ['complete', 'correct', 'team'].includes(group) ? '#/corrections' : '#/',
    });
  }
  planned.sort((a, b) => a.at - b.at);
  // room for 4 notices (2 on a phone): beyond that, the newest stay and one notice sums up the rest
  const room = matchMedia('(max-width: 640px)').matches ? 2 : 4;
  if (planned.length > room) {
    const rest = planned.slice(0, planned.length - (room - 1));
    const byChip = new Map();
    for (const p of rest) byChip.set(p.chip, (byChip.get(p.chip) ?? 0) + p.count);
    notify({
      kind: 'info', chip: 'อัปเดต', title: `อีก ${int(rest.reduce((n, p) => n + p.count, 0))} รายการ`,
      text: [...byChip].map(([chip, n]) => `${chip} ${int(n)}`).join(' · '), href: '#/corrections',
    });
    planned.splice(0, rest.length);
  }
  planned.forEach((p) => notify(p));
}

/** On pages other than the overview (which already polls): look for changes every 30 s. */
function watchChanges(ctx) {
  const look = () => api('/overview', { quiet: true }).then(({ data }) => { if (ctx.alive()) noticeChanges(data); }).catch(() => {});
  look();
  ctx.every(30_000, look);
}

/** Status of one stored draw: corrected by the team (how often), or confirmed by the team as it was. */
function drawBadges(d) {
  const by = [d.lockedBy, d.lockedReason].filter(Boolean).join(' · ') || null;
  return h('span', { class: 'badges' }, nodes(d.revision > 1
    ? h('span', { class: 'badge b-wait', title: by }, `แก้ไขแล้ว ${int(d.revision - 1)} ครั้ง`)
    : d.locked ? h('span', { class: 'badge b-info', title: by }, 'ยืนยันโดยทีม') : null));
}

const digits = (name, label, maxlength, value = '') => {
  const el = input({ name, inputmode: 'numeric', maxlength, required: true, value, class: 'inp num', 'aria-label': label });
  el.addEventListener('input', () => { el.value = el.value.replace(/\D/g, '').slice(0, maxlength); });
  return field(label, el);
};
const reasonField = (placeholder = 'เช่น ตรวจกับประกาศทางการแล้ว เลขที่อ่านจากรูปผิด') => field('เหตุผล (จำเป็น)', h('textarea', { class: 'inp prose', name: 'reason', rows: 2, maxlength: 500, required: true, placeholder }),
  'บันทึกไว้ในประวัติการแก้ไขและบันทึกการเปลี่ยนแปลง');

/** Admin: set the right numbers for one draw (also adds a draw that never came in). */
function overrideDialog({ lottery, draw = null, suggest = null, reason = null, onDone }) {
  const dateInput = draw ? null : input({ name: 'date', type: 'date', required: true, value: todayKey(), max: todayKey() });
  const form = h('form', { class: 'form', novalidate: true },
    draw ? h('p', { class: 'note' }, 'ผลในระบบตอนนี้: ', h('strong', { class: 'num', text: pairText(draw.number, draw.bottom2) })) : field('งวดวันที่', dateInput),
    h('div', { class: 'row fields' }, digits('top', 'ผลรางวัล', 16, suggest?.top ?? draw?.number ?? ''), digits('bottom', '2 ตัวล่าง', 8, suggest?.bottom ?? draw?.bottom2 ?? '')),
    reasonField(reason ?? undefined),
    h('p', { class: 'callout', text: 'บันทึกแล้ว API ส่งเลขใหม่ภายใน 1 นาที เลขเดิมและเหตุผลเก็บไว้ในหน้า "การแก้ไขผล" ระบบจะไม่เขียนทับผลที่ทีมแก้' }),
    formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, icon('edit'), 'บันทึกผล')));
  const m = modal({ title: draw ? `แก้ผล ${lottery.name} งวด ${dateTh(draw.drawDate)}` : `เพิ่มหรือแก้ผล ${lottery.name}`, content: form });
  onSubmit(form, async (fd) => {
    const date = draw?.drawDate ?? String(fd.get('date'));
    if (!isYmd(date)) throw new Error('เลือกงวดวันที่');
    const body = { top: String(fd.get('top')), bottom: String(fd.get('bottom')), reason: String(fd.get('reason')).trim() };
    if (!body.top || !body.bottom) throw new Error('ใส่ผลรางวัลและ 2 ตัวล่าง');
    if (body.reason.length < 3) throw new Error('ใส่เหตุผลอย่างน้อย 3 ตัวอักษร');
    await api(`/draws/${encodeURIComponent(lottery.slug)}/${date}/override`, { method: 'POST', body });
    m.close();
    toast('บันทึกผลแล้ว API แสดงผลใหม่ภายใน 1 นาที');
    await onDone?.();
  });
  (dateInput ?? form.querySelector('input[name=top]')).focus();
}

/** One draw's change history, newest first (shown inline under its row). */
function revisionList(revisions) {
  if (!revisions.length) return h('p', { class: 'muted small', text: 'ยังไม่เคยเปลี่ยนตัวเลข (ทีมยืนยันค่าเดิม)' });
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
  const live = h('span', { class: 'live on' }, h('i', { 'aria-hidden': 'true' }), 'อัปเดตเองทุก 30 วินาที');
  const seen = new Set();
  let first = true;
  renderShell(ctx, pageFrame({
    title: 'ภาพรวม',
    sub: dateLongTh(todayKey()),
    actions: isAdmin() ? h('button', { class: 'btn primary', type: 'button', on: { click: () => createKeyDialog(() => go('/keys')) } }, icon('plus'), 'สร้าง API key') : null,
  },
  section({ title: 'สถานะระบบ' }, healthSlot),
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
        healthLine(data.health),
        receiverProblem(data.worker, data.telegram, { setupLink: true }),
        h('div', { class: 'facts' },
          fact('ผลวันนี้', `${int(data.counts.today)} หวย`),
          fact('ผลในระบบ', `${int(data.counts.draws)} งวด`),
          fact('API key ที่ใช้งาน', int(data.counts.keysActive)),
          fact('เรียก API แล้ว', `${int(data.counts.requests)} ครั้ง`),
          h('span', null, 'การแก้ไขผล 7 วัน ', h('a', { href: '#/corrections' }, h('strong', { text: `${int(data.correctionsWeek ?? 0)} รายการ` })))),
        overdueCallout(data.overdue),
        data.telegramMismatches?.length ? mismatchCallout(data.telegramMismatches) : null));
      noticeChanges(data);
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
      : empty(all.length ? 'ไม่พบหวยที่ค้นหา' : 'ยังไม่มีผลของวันนี้', all.length ? 'ลองเปลี่ยนคำค้นหรือประเภท' : (isToday ? 'ผลจะขึ้นเองเมื่อหวยแต่ละตัวออก' : 'ไม่มีผลของวันนั้นในระบบ'))));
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
      h('thead', null, h('tr', null, ['หวย', 'ประเภท', 'ออกผล', 'งวดล่าสุด', 'ผลในระบบ', 'สถานะ'].map((c, i) => h('th', { class: [i === 4 ? 'r' : '', [1, 4, 5].includes(i) ? 'hide-sm' : ''].join(' ').trim() || null, scope: 'col', text: c })))),
      h('tbody', null, rows.map((l) => h('tr', { class: l.isActive ? null : 'is-off' },
        h('td', { class: 't-name' }, h('a', { href: `#/lotteries/${encodeURIComponent(l.slug)}` }, flagImg(l.flag), h('span', { text: l.name })), h('span', { class: 't-sub mono indent', text: l.slug })),
        h('td', { class: 'hide-sm' }, typeTag(l.type, l.typeName)),
        h('td', { class: 'nowrap', text: l.drawTime ? `${l.drawTime} น.` : '–' }),
        h('td', { class: 'nowrap', text: dateTh(l.lastDrawDate) }),
        h('td', { class: 'r num hide-sm', text: int(l.draws) }),
        h('td', { class: 'hide-sm' }, l.isActive ? badge('ok', 'เปิด') : badge('idle', 'ปิดชั่วคราว')))))))
      : empty('ไม่พบหวยที่ค้นหา', 'ลองเปลี่ยนคำค้นหรือประเภท')));
  };
  renderShell(ctx, pageFrame({ title: 'หวยทั้งหมด', sub: 'หวยที่ระบบเก็บผล' },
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
      : empty('ยังไม่มีผลในระบบ', 'ผลจะขึ้นเมื่อหวยนี้ออกผล'));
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
        ['สถานะ', lottery.isActive ? badge('ok', 'เปิด') : badge('idle', 'ปิดชั่วคราว')],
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

  /** Open a panel under the row: who corrected it and the change history; on phones also the row's actions. */
  const togglePanel = async (row, d) => {
    const toggles = row.querySelectorAll('[aria-expanded]');
    if (row.nextElementSibling?.classList.contains('hist-row')) {
      row.nextElementSibling.remove();
      for (const t of toggles) t.setAttribute('aria-expanded', 'false');
      return;
    }
    for (const t of toggles) t.setAttribute('aria-expanded', 'true');
    const acts = isAdmin() ? h('div', { class: 'row show-sm' }, editBtn(d)) : null;
    const cell = h('td', { colspan: cols });
    row.after(h('tr', { class: 'hist-row' }, cell));
    if (!hasHistory(d)) return cell.replaceChildren(...nodes(acts));
    cell.replaceChildren(...nodes(acts, h('p', { class: 'muted small', text: 'กำลังโหลด…' })));
    try {
      const { data: detail } = await api(`/draws/${encodeURIComponent(slug)}/${d.drawDate}`);
      cell.replaceChildren(...nodes(
        acts,
        detail.locked ? h('p', { class: 'small' }, 'แก้โดย ', h('strong', { text: detail.lockedBy ?? '–' }), ` เมื่อ ${dateTimeTh(detail.lockedAt)}`,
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
    if (isAdmin()) wide.push(editBtn(d, { label: hasHistory(d) }));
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
        const row = h('tr', null,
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
  ] : empty('ยังไม่มีผลย้อนหลัง', 'ผลจะขึ้นที่นี่เมื่อหวยนี้ออกผล')));
}

// ---------- corrections ----------

/** "45 นาที" / "3 ชม. 20 นาที". */
const lateText = (min) => (min < 60 ? `${int(min)} นาที` : `${int(Math.floor(min / 60))} ชม.${min % 60 ? ` ${int(min % 60)} นาที` : ''}`);
let overdueOpen = false; // the longer list stays open across the 30-second refreshes

/** Draws past their time (+30 min, last 24 h) with no result yet, and days that look like a stock market holiday. */
function overdueCallout(overdue) {
  const items = overdue?.items ?? [];
  const holidays = (overdue?.holidays ?? []).map((d) => h('span', { class: 'small',
    text: `${d.typeName} ${int(d.count)} จาก ${int(d.due)} หวยไม่มีผลวันที่ ${dateTh(d.day)} น่าจะเป็นวันหยุดตลาด (${d.names.join(', ')})` }));
  if (!items.length) return holidays.length ? h('div', { class: 'callout' }, h('strong', { text: 'อาจเป็นวันหยุดตลาด' }), holidays) : null;
  const row = (i) => h('li', null,
    h('a', { href: `#/lotteries/${encodeURIComponent(i.slug)}` }, flagImg(i.flag), h('span', { text: `${i.name} · ${dateTh(i.drawDate)}` })),
    h('span', { class: 'mismatch-vals', text: `ออกผล ${i.drawTime} น. · เลยมา ${lateText(i.lateMin)}` }));
  const SHOWN = 6;
  const rest = items.slice(SHOWN);
  return h('div', { class: 'callout warn' },
    h('strong', { text: `ถึงเวลาแล้วแต่ยังไม่มีผล ${int(items.length)} งวด` }),
    h('span', { text: 'ดูโพสต์ที่ข้ามในหน้า "รับผล" ก่อน ถ้าไม่มี ให้ตรวจกับผลทางการแล้วกด "เพิ่ม/แก้ผลงวดอื่น" ที่หน้าหวยนั้น' }),
    h('ul', { class: 'mismatches' }, items.slice(0, SHOWN).map(row)),
    rest.length ? h('details', { class: 'more', open: overdueOpen, on: { toggle: (e) => { overdueOpen = e.currentTarget.open; } } },
      h('summary', { text: `แสดงอีก ${int(rest.length)} งวด` }), h('ul', { class: 'mismatches' }, rest.map(row))) : null,
    holidays);
}

/** A result image read differently from what we store (24 h, still open): someone should check which one is right. */
function mismatchCallout(items) {
  // admin: after checking the official result, take the image's reading in one step (logged with the reason)
  const useRead = (m) => (isAdmin() ? h('button', { class: 'btn sm', type: 'button', on: { click: () => overrideDialog({
    lottery: { slug: m.slug, name: m.name }, draw: { drawDate: m.drawDate, number: m.storedTop, bottom2: m.storedBottom },
    suggest: { top: m.topNumber, bottom: m.bottomNumber }, reason: 'เช่น ตรวจกับผลทางการแล้ว ค่าที่อ่านจากรูปถูก', onDone: () => route(),
  }) } }, icon('edit'), 'ใช้ค่าที่อ่านจากรูป') : null);
  return h('div', { class: 'callout warn' },
    h('strong', { text: `ผลที่อ่านจากรูปไม่ตรงกับในระบบ ${int(items.length)} งวด` }),
    h('span', { text: 'ระบบยังใช้ค่าเดิม ตรวจกับประกาศทางการ ถ้าค่าที่อ่านจากรูปถูก กด "ใช้ค่าที่อ่านจากรูป"' }),
    h('ul', { class: 'mismatches' }, items.map((m) => h('li', null,
      h('a', { href: `#/lotteries/${encodeURIComponent(m.slug)}` }, flagImg(m.flag), h('span', { text: `${m.name} · ${dateTh(m.drawDate)}` })),
      h('span', { class: 'mismatch-vals' },
        h('span', null, 'อ่านจากรูป ', h('strong', { class: 'num', text: pairText(m.topNumber, m.bottomNumber) })),
        h('span', null, 'ในระบบ ', h('strong', { class: 'num', text: pairText(m.storedTop, m.storedBottom) }))),
      useRead(m)))));
}

function correctionsPage(ctx) {
  const page = Math.max(1, Number.parseInt(ctx.query.get('page'), 10) || 1);
  const slot = h('div', null, skeleton(6));
  renderShell(ctx, pageFrame({ title: 'การแก้ไขผล', sub: 'ทุกครั้งที่ตัวเลขเปลี่ยนหลังประกาศ' },
    section({ title: 'ประวัติการแก้ไข', flush: true }, slot)));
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
  ] : empty('ยังไม่มีการแก้ไขผล', 'ถ้าทีมแก้ผล รายการจะขึ้นที่นี่ พร้อมเลขเดิม เลขใหม่ และเหตุผล')));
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

// ---------- receiver ----------

const TG_STATUS = {
  inserted: ['ok', 'บันทึกแล้ว'], upgraded: ['ok', 'เติมเลขเต็ม'], corrected: ['wait', 'แก้ผลอัตโนมัติ'], confirmed: ['ok', 'ตรงกับที่มี'], read: ['info', 'อ่านได้'], mismatch: ['err', 'ไม่ตรง'],
  pending: ['wait', 'รอผล'], skipped: ['idle', 'ข้าม'],
};

/** Bangkok minutes since midnight of a moment, and of a "HH:MM" draw time. */
const minuteOf = (iso) => Math.floor(Date.parse(iso) / 60000 + 7 * 60) % 1440;
const drawMinute = (hhmm) => (hhmm ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) : null);

/** Admin: a skipped post (its name was not readable): pick the lottery, check the numbers read, store the result. */
async function assignDialog(post, onDone) {
  const lotteries = (await api('/lotteries')).data;
  const date = dayKey(post.postedAt);
  const at = minuteOf(post.postedAt);
  const gap = (l) => {
    const m = drawMinute(l.drawTime);
    return m === null ? 9999 : Math.min(Math.abs(m - at), 1440 - Math.abs(m - at));
  };
  const stored = (l) => l.lastDrawDate === date;
  const words = (post.title ?? '').toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  const hits = (l) => words.filter((w) => l.name.toLowerCase().includes(w)).length;
  // nearest draw time first; the likeliest one still without a result is picked (the admin checks it against the card)
  const sorted = [...lotteries].sort((a, b) => gap(a) - gap(b) || a.name.localeCompare(b.name, 'th'));
  const guess = sorted.filter((l) => gap(l) <= 30 && !stored(l)).sort((a, b) => hits(b) - hits(a) || gap(a) - gap(b))[0] ?? null;
  const picker = h('select', { class: 'inp', name: 'slug', required: true },
    h('option', { value: '', text: 'เลือกหวย', selected: !guess }),
    sorted.map((l) => h('option', { value: l.slug, selected: l === guess, text: `${l.name} · ${l.drawTime ? `${l.drawTime} น.` : '–'}${stored(l) ? ' · มีผลแล้ว' : ''}` })));
  const dateInput = input({ name: 'date', type: 'date', required: true, value: date, max: todayKey() });
  const form = h('form', { class: 'form', novalidate: true },
    h('p', { class: 'note' }, `โพสต์ ${clockTh(post.postedAt)} น. · อ่านชื่อได้ `, h('strong', { text: post.title ? `"${post.title}"` : 'ไม่ได้' }),
      ' ตรวจกับรูปในกลุ่มรับผลก่อนบันทึก'),
    field('หวย', picker, 'เรียงตามเวลาออกผลที่ใกล้เวลาโพสต์ที่สุด'),
    field('งวดวันที่', dateInput),
    h('div', { class: 'row fields' }, digits('top', 'ผลรางวัล', 16, post.read?.top ?? ''), digits('bottom', '2 ตัวล่าง', 8, post.read?.bottom ?? '')),
    reasonField('เช่น ตรวจกับรูปในกลุ่มรับผลแล้ว ชื่อหวยอ่านไม่ออก'),
    formMsg(),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'ยกเลิก'),
      h('button', { class: 'btn primary', type: 'submit' }, icon('edit'), 'บันทึกผล')));
  const m = modal({ title: 'บันทึกผลจากโพสต์ที่ข้าม', content: form });
  onSubmit(form, async (fd) => {
    const body = { slug: String(fd.get('slug')), date: String(fd.get('date')), top: String(fd.get('top')), bottom: String(fd.get('bottom')), reason: String(fd.get('reason')).trim() };
    if (!body.slug) throw new Error('เลือกหวย');
    if (!isYmd(body.date)) throw new Error('เลือกงวดวันที่');
    if (!body.top || !body.bottom) throw new Error('ใส่ผลรางวัลและ 2 ตัวล่าง');
    if (body.reason.length < 3) throw new Error('ใส่เหตุผลอย่างน้อย 3 ตัวอักษร');
    await api(`/receiver/posts/${post.source ?? 1}/${post.messageId}/assign`, { method: 'POST', body });
    m.close();
    toast('บันทึกผลแล้ว API แสดงผลใหม่ภายใน 1 นาที');
    await onDone?.();
  });
  picker.focus();
}

/** Setup steps, done once on the server, until Telegram is configured. */
function setupSection(t) {
  return section({ title: 'ตั้งค่าการรับผล', sub: 'ทำครั้งเดียวบน server' },
    h('p', { class: 'note', text: 'ระบบรับผลหวยจากรูปที่ช่อง Telegram โพสต์ โดยใช้บัญชี Telegram ของระบบส่งต่อรูปเข้ากลุ่มรับผลของทีม แล้วอ่านตัวเลขจากรูป' }),
    h('ol', { class: 'steps' }, [
      ['บัญชีระบบ', 'สร้าง api_id / api_hash ด้วยบัญชี Telegram ของระบบที่ my.telegram.org แล้วใส่ TG_API_ID, TG_API_HASH และ TG_SOURCE_CHANNEL ใน .env (หลายช่องคั่นด้วย , )'],
      ['ล็อกอิน', 'รัน npm run tg:login แล้วใส่เบอร์และรหัสที่ Telegram ส่งมา'],
      ['สร้างกลุ่ม', 'รัน npm run tg:setup ระบบจะสร้างกลุ่มและให้ลิงก์เชิญทีม'],
      ['ทดสอบ', 'รัน npm run tg:check -- --days 3 เพื่อเทียบผลที่อ่านได้กับที่มีในระบบ'],
      ['เริ่มรับผล', 'restart server ระบบจะเริ่มบันทึกผลเอง (ตั้ง TG_FILL_IN=false ถ้าต้องการให้อ่านอย่างเดียวก่อน)'],
    ].map(([title, body]) => h('li', null, h('div', null, h('span', { class: 'step-title', text: title }), h('span', { class: 'step-body', text: body }))))),
    t?.state?.problem ? h('p', { class: 'muted small', text: t.state.problem }) : null);
}

/** Admin, on a skipped post: store its result by picking the lottery. */
const assignButton = (r) => (isAdmin() && r.status === 'skipped'
  ? h('button', { class: 'btn sm assign', type: 'button', on: { click: () => assignDialog(r, () => route()).catch((err) => { if (!err.handled) toast(err.message, { error: true }); }) } },
    icon('edit'), 'เลือกหวยแล้วบันทึก')
  : null);

/** Which machine reads Telegram, the connection, today's outcomes and the latest posts. */
/** "บันทึกแล้ว 34 · ตรงกับที่มี 3 · …" for one day's outcomes. */
const dayCounts = (today = {}) => [['บันทึกแล้ว', today.inserted], ['เติมเลขเต็ม', today.upgraded], ['แก้ผลอัตโนมัติ', today.corrected], ['ตรงกับที่มี', today.confirmed],
  ['อ่านได้ (ยังไม่บันทึก)', today.read], ['ไม่ตรง', today.mismatch], ['รอผล', today.pending], ['ข้าม', today.skipped]]
  .filter(([, n]) => n).map(([label, n]) => `${label} ${int(n)}`).join(' · ') || 'ยังไม่มีโพสต์วันนี้';

function receiverSections(worker, t) {
  const st = t.state ?? {};
  const today = t.today ?? {};
  const live = worker?.active && st.connected;
  const several = (t.sources?.length ?? 0) > 1;
  // with several channels: one line each, by number (the console never names a channel)
  const perSource = several ? t.sources.map((x) => [`ช่อง ${x.index}`, h('span', null,
    x.live?.problem ? [badge('err', 'เปิดช่องไม่ได้'), ' ', h('span', { class: 't-sub', text: x.live.problem })] : null,
    x.compareOnly ? [badge('info', 'อ่านเทียบอย่างเดียว'), ' '] : null,
    dayCounts(x.today), x.today?.lastPostAt ? h('span', { class: 't-sub', text: `โพสต์ล่าสุด ${dateTimeTh(x.today.lastPostAt)}` }) : null)]) : [];
  const from = (r) => (several ? `ช่อง ${r.source} · ` : '');
  return [
    section({ title: 'ตัวรับผล' },
      h('div', { class: 'health' },
        live ? badge('ok', 'เชื่อมต่ออยู่') : badge('wait', 'ยังไม่เชื่อมต่อ'),
        t.fillIn ? badge('ok', 'บันทึกผลที่ยังไม่มีให้อัตโนมัติ') : badge('info', 'อ่านอย่างเดียว ยังไม่บันทึก')),
      live && st.lastError ? h('p', { class: 'callout err', text: `ข้อผิดพลาดล่าสุด: ${st.lastError}` }) : null,
      kvList([
        worker ? ['เครื่องที่รับผล', h('span', { class: 'mono', text: worker.holder })] : null,
        ['โพสต์ล่าสุด', today.lastPostAt ? `${dateTimeTh(today.lastPostAt)} (${ago(today.lastPostAt)})` : 'ยังไม่มี'],
        ['วันนี้', dayCounts(today)],
        ...perSource,
      ]),
      h('p', { class: 'note', text: several
        ? 'ช่องไหนโพสต์ก่อนบันทึกก่อน อีกช่องใช้ยืนยัน ถ้าได้เลขเต็ม 5–6 หลักที่ 3 ตัวบนกับ 2 ตัวล่างตรงกัน จะเติมเลขเต็มให้ผลที่มีแค่ 3 ตัวบน ไม่เขียนทับผลที่ทีมแก้ ถ้าอ่านได้ไม่ตรงกัน จะขึ้นเตือนที่หน้าภาพรวมให้ทีมตรวจ'
        : 'บันทึกเฉพาะงวดที่ยังไม่มี ไม่เขียนทับผลเดิม ถ้าอ่านได้ไม่ตรงกับในระบบ จะขึ้นเตือนที่หน้าภาพรวมให้ทีมตรวจ หวยที่เก็บเลขเต็ม 5–6 หลัก ถ้ารูปมีแค่ 3 ตัวบนกับ 2 ตัวล่าง จะบันทึกเลข 3 ตัวบน' })),
    section({ title: 'โพสต์ล่าสุด', flush: true }, t.recent?.length ? [
      // phones: one stacked item per post (a four-column table squeezes the names to a word per line)
      h('ul', { class: 'revs only-narrow pad' }, t.recent.map((r) => {
        const [kind, label] = TG_STATUS[r.status] ?? ['idle', r.status];
        const notes = [`${from(r)}${timeTh(r.postedAt)}`, r.drawDate ? `งวด ${dateTh(r.drawDate)}` : null,
          r.status === 'mismatch' ? `ในระบบ ${pairText(r.storedTop, r.storedBottom)}` : null, r.reason].filter(Boolean).join(' · ');
        return h('li', null,
          h('span', { class: 'post-head' }, h('strong', { text: r.name ?? 'ไม่ทราบชื่อหวย' }), badge(kind, label)),
          r.topNumber ? h('strong', { class: 'num', text: pairText(r.topNumber, r.bottomNumber) }) : null,
          h('span', { class: 't-sub', text: notes }),
          assignButton(r));
      })),
      h('div', { class: 'table-wrap only-wide' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['เวลา', 'หวย', 'ผลที่อ่านได้', 'สถานะ'].map((c) => h('th', { scope: 'col', text: c })))),
      h('tbody', null, t.recent.map((r) => {
        const [kind, label] = TG_STATUS[r.status] ?? ['idle', r.status];
        return h('tr', null,
          h('td', { class: 'nowrap' }, h('span', { text: timeTh(r.postedAt) }), several ? h('span', { class: 't-sub', text: `ช่อง ${r.source}` }) : null),
          h('td', null, h('span', { text: r.name ?? '–' }), r.drawDate ? h('span', { class: 't-sub', text: dateTh(r.drawDate) }) : null),
          h('td', { class: 'numcell', text: r.topNumber ? pairText(r.topNumber, r.bottomNumber) : '–' }),
          h('td', null, badge(kind, label),
            r.status === 'mismatch' ? h('span', { class: 't-sub', text: `ในระบบ ${pairText(r.storedTop, r.storedBottom)}` }) : null,
            r.reason ? h('span', { class: 't-sub', text: r.reason }) : null,
            assignButton(r)));
      }))))] : empty('ยังไม่มีโพสต์', 'โพสต์ใหม่ของช่องจะขึ้นที่นี่ พร้อมผลที่อ่านได้')),
  ];
}

function receiverPage(ctx) {
  const slot = h('div', { class: 'stack' }, skeleton(4));
  const render = ({ data }) => [
    section({ title: 'สถานะ' }, healthLine(data.health), receiverProblem(data.worker, data.telegram)),
    data.telegram.configured ? receiverSections(data.worker, data.telegram) : setupSection(data.telegram),
  ];
  renderShell(ctx, pageFrame({ title: 'รับผล', sub: 'อ่านผลหวยจากรูปที่ช่อง Telegram โพสต์' }, slot));
  fill(slot, () => api('/receiver'), render);
  ctx.every(30_000, () => fill(slot, () => api('/receiver'), render, { refresh: true }));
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
  'draw.corrected': 'ระบบอัปเดตผล', 'draw.conflict': 'ผลที่ทีมแก้ไม่ตรงกับข้อมูลที่เข้ามา', 'draw.override': 'แก้ผล', 'draw.lock': 'ยืนยันผล',
  'draw.unlock': 'ยกเลิกการแก้ของทีม', 'draw.telegram': 'บันทึกผลจาก Telegram', 'draw.telegram_mismatch': 'ผลที่อ่านจากรูปไม่ตรงกับในระบบ',
  'draw.telegram_assign': 'บันทึกผลจากโพสต์ที่ข้าม', 'draw.telegram_complete': 'เติมเลขเต็มจาก Telegram', 'draw.telegram_correct': 'ระบบแก้ผลจาก Telegram',
  'lottery.auto_status': 'ระบบปรับสถานะหวยตามผล',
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
  if (pairOf(details.locked)) return `ทีมแก้ไว้ ${pairOf(details.locked)} · ข้อมูลที่เข้ามา ${pairOf(details.source)}`;
  if (pairOf(details.read)) return `อ่านจากรูป ${pairOf(details.read)} · ในระบบ ${pairOf(details.stored)}`;
  if (typeof details.left === 'number') return `เหลือรหัสสำรอง ${int(details.left)}`;
  if (Array.isArray(details.opened) || Array.isArray(details.closed)) {
    return [details.opened?.length ? `เปิด (มีผลใน 35 วัน): ${details.opened.join(', ')}` : null,
      details.closed?.length ? `ปิด (ไม่มีผลเกิน 35 วัน): ${details.closed.join(', ')}` : null].filter(Boolean).join(' · ');
  }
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
