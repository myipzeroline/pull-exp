// zeroLotto admin console (single page, no dependencies). The server checks every permission again;
// the UI only hides what a user cannot do.
import {
  $root, h, nodes, api, session, toast, fail, busy, copy, icon, modal, confirmDialog, revealDialog, secretBox, onSubmit, field,
  input, formMsg, pageFrame, section, skeleton, empty, errorBox, fill, dropdown, badge, dateTh, dateLongTh, dateTimeTh, int,
  ago, todayKey, shiftDay, safeHref,
} from './ui.js';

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

function renderTotp() {
  const code = codeInput();
  const form = h('form', { class: 'form', novalidate: true }, code, formMsg(), h('button', { class: 'btn primary block', type: 'submit' }, 'ยืนยัน'));
  onSubmit(form, async (fd) => {
    await api('/login/totp', { method: 'POST', body: { code: String(fd.get('code')).trim() }, quiet: true }).catch((err) => {
      if (err.code === 'unauthorized') renderLogin(err.message);
      throw err;
    });
    await boot();
  });
  code.addEventListener('input', () => {
    if (code.value.length === 6) form.requestSubmit();
  });
  authCard('ยืนยันตัวตน 2 ขั้นตอน',
    h('p', { class: 'note', text: 'ใส่รหัส 6 หลักจากแอป Authenticator ในมือถือของคุณ' }),
    form,
    h('button', { class: 'linkbtn', type: 'button', on: { click: logout } }, 'ใช้บัญชีอื่น'));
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

// ---------- shell ----------

// [path, label, icon, section, adminOnly]
const NAV = [
  ['/', 'ภาพรวม', 'dashboard', 'main'],
  ['/results', 'ผลหวย', 'ticket', 'main'],
  ['/lotteries', 'หวยทั้งหมด', 'grid', 'main'],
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
      h('a', { href: `#/lotteries/${encodeURIComponent(r.slug)}`, text: r.name }),
      meta ? h('span', { class: 'res-meta', text: meta }) : null),
    numbers(r));
}

/** Results grouped by lottery type, in the source's group order. */
function resultsList(results, { fresh = new Set(), showDate = false } = {}) {
  const groups = new Map();
  for (const r of results) {
    if (!groups.has(r.type)) groups.set(r.type, []);
    groups.get(r.type).push(r);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (TYPE_ORDER.get(a) ?? 99) - (TYPE_ORDER.get(b) ?? 99))
    .map(([, rows]) => h('div', { class: 'res-group' },
      h('div', { class: 'res-group-head' }, h('span', { text: rows[0].typeName }), h('span', { class: 'count', text: `· ${int(rows.length)} หวย` })),
      h('ul', { class: 'res' }, rows.map((r) => resultRow(r, { showDate, fresh: fresh.has(r.slug) })))));
}

function typeChips(selected, onPick, counts = null) {
  return h('div', { class: 'chips', role: 'group', 'aria-label': 'ประเภทหวย' },
    [['', 'ทั้งหมด'], ...TYPES].map(([t, label]) => h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(selected === t), on: { click: () => onPick(t) },
    }, label, counts && t && counts.get(t) != null ? h('span', { class: 'count', text: int(counts.get(t)) }) : null)));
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

function healthLine(lastPollAt, status) {
  const ok = status === 'ok';
  const text = lastPollAt ? `ดึงผลล่าสุดสำเร็จ ${ago(lastPollAt)}` : 'ยังไม่เคยดึงผลสำเร็จ ตรวจว่าตัวดึงข้อมูลกำลังทำงาน';
  return h('div', { class: 'health' }, badge(ok ? 'ok' : 'wait', ok ? 'ทำงานปกติ' : 'ข้อมูลอาจไม่อัปเดต'), h('span', { class: 'health-text', text }));
}

/** The newest error of a job, when it is newer than its last success. */
function openError(job) {
  if (!job?.lastErrorAt) return null;
  if (job.lastSuccessAt && new Date(job.lastSuccessAt) > new Date(job.lastErrorAt)) return null;
  return h('p', { class: 'callout err' }, `ข้อผิดพลาดล่าสุด ${dateTimeTh(job.lastErrorAt)}: `, h('span', { class: 'mono', text: job.lastError ?? '' }));
}

const apiExample = (path, key = 'lt_ใส่ API key') => `curl -H "x-api-key: ${key}" \\\n  ${location.origin}${path}`;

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
        healthLine(data.health.lastPollAt, data.health.status),
        openError(data.jobs['poll-latest']),
        h('div', { class: 'facts' },
          fact('ผลวันนี้', `${int(data.counts.today)} หวย`),
          fact('ประวัติย้อนหลังครบ', `${int(data.counts.historySynced)}/${int(data.counts.lotteries)} หวย`),
          fact('ผลในระบบ', `${int(data.counts.draws)} งวด`),
          fact('API key ที่ใช้งาน', int(data.counts.keysActive)),
          fact('เรียก API แล้ว', `${int(data.counts.requests)} ครั้ง`))));
      todaySlot.replaceChildren(...nodes(data.today.length
        ? resultsList(data.today, { fresh })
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
        h('td', { class: 't-name' }, h('a', { href: `#/lotteries/${encodeURIComponent(l.slug)}`, text: l.name }), h('span', { class: 't-sub mono', text: l.slug })),
        h('td', { class: 'hide-sm', text: l.typeName }),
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
  renderShell(ctx, pageFrame({ title: lottery.name, sub: lottery.typeName, crumb: back },
    h('div', { class: 'split' },
      section({ title: 'งวดล่าสุด', aside: lottery.latest ? dateLongTh(lottery.latest.drawDate) : null },
        lottery.latest
          ? h('div', { class: 'latest' }, numbers(lottery.latest, { large: true, top2: true }))
          : empty('ยังไม่มีผลในระบบ', 'ผลจะขึ้นเมื่อดึงข้อมูลของหวยนี้ได้')),
      section({ title: 'ข้อมูลหวย' }, kvList([
        ['ประเภท', lottery.typeName],
        ['เวลาออกผล', lottery.drawTime ? `${lottery.drawTime} น. (เวลาไทย)` : '–'],
        ['slug', h('span', { class: 'mono', text: lottery.slug })],
        ['ต้นทาง', lottery.isActive ? badge('ok', 'เปิด') : badge('idle', 'ปิดชั่วคราว')],
        ['ประวัติย้อนหลัง', lottery.historySynced ? badge('ok', 'ดึงครบแล้ว') : badge('wait', 'กำลังดึง')],
        lottery.sourceUrl ? ['เว็บผลอ้างอิง', h('a', { href: safeHref(lottery.sourceUrl), target: '_blank', rel: 'noopener noreferrer' }, 'เปิดเว็บ ', icon('external'))] : null,
      ]))),
    section({ title: 'ผลย้อนหลัง', flush: true }, historySlot),
    section({ title: 'เรียกผลหวยนี้ผ่าน API' },
      h('pre', { class: 'code', text: apiExample(apiPath) }),
      h('div', { class: 'row' },
        h('button', { class: 'btn sm', type: 'button', on: { click: () => copy(`${location.origin}${apiPath}`) } }, icon('copy'), 'คัดลอก URL'),
        h('a', { class: 'btn sm quiet', href: '/docs', target: '_blank', rel: 'noopener' }, 'เอกสาร API ', icon('external'))))));

  fill(historySlot, () => api(`/lotteries/${encodeURIComponent(slug)}/results?page=${page}&limit=30`), ({ data }) => (data.items.length ? [
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['งวดวันที่', 'ผลรางวัล', '3 ตัวบน', '2 ตัวบน', '2 ตัวล่าง'].map((c) => h('th', { scope: 'col', text: c })))),
      h('tbody', null, data.items.map((d) => h('tr', null,
        h('td', { class: 'nowrap', text: dateTh(d.drawDate) }),
        h('td', { class: 'numcell main', text: d.number }),
        h('td', { class: 'numcell', text: d.top3 }),
        h('td', { class: 'numcell', text: d.top2 }),
        h('td', { class: 'numcell', text: d.bottom2 })))))),
    pager({ page: data.page, totalPages: data.totalPages, total: data.total, unit: 'งวด', onPage: (p) => go(withQuery(`/lotteries/${slug}`, { page: p })) }),
  ] : empty('ยังไม่มีผลย้อนหลัง', 'ระบบจะดึงประวัติของหวยนี้ให้เองในเบื้องหลัง')));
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

const POLL_STATS = (st) => (st ? `พบ ${int(st.draws)} ผล · ใหม่ ${int(st.inserted)} · แก้ไข ${int(st.updated)}${st.skipped ? ` · ยังไม่ครบ (ข้าม) ${int(st.skipped)}` : ''}` : '–');
const HISTORY_STATS = (st) => (st ? `${int(st.lotteries)} หวย · ${int(st.pages)} หน้า · ผลใหม่ ${int(st.inserted)} · แก้ไข ${int(st.updated)} · ผิดพลาด ${int(st.errors?.length ?? st.errors ?? 0)}` : '–');

function scraperPage(ctx) {
  const slot = h('div', { class: 'stack' }, skeleton(4));
  const render = ({ data }) => {
    const jobs = Object.fromEntries(data.jobs.map((j) => [j.job, j]));
    const poll = jobs['poll-latest'];
    const hist = jobs['sync-history'];
    const ageSec = poll?.lastSuccessAt ? (Date.now() - new Date(poll.lastSuccessAt)) / 1000 : null;
    const when = (iso) => (iso ? `${dateTimeTh(iso)} (${ago(iso)})` : 'ยังไม่เคย');
    return [
      section({ title: 'สถานะ' }, healthLine(poll?.lastSuccessAt ?? null, ageSec !== null && ageSec <= 300 ? 'ok' : 'degraded'),
        h('p', { class: 'note', text: 'ระบบอ่านผลจากหน้าเว็บสาธารณะของเว็บต้นทาง ถ้าเว็บต้นทางเปลี่ยนหน้าตา ระบบจะหยุดเขียนข้อมูลและแจ้งข้อผิดพลาดที่นี่' })),
      section({ title: 'ดึงผลวันนี้', sub: `ทุก ${int(data.source.pollIntervalSec)} วินาที` }, kvList([
        ['สำเร็จล่าสุด', when(poll?.lastSuccessAt)],
        ['ผลรอบล่าสุด', POLL_STATS(poll?.lastStats)],
      ]), openError(poll)),
      section({ title: 'ดึงผลย้อนหลัง', sub: `ทุก ${int(data.source.historyIntervalHours)} ชั่วโมง` }, kvList([
        ['ประวัติครบแล้ว', `${int(data.counts.historySynced)} จาก ${int(data.counts.total)} หวย`],
        ['สำเร็จล่าสุด', when(hist?.lastSuccessAt)],
        ['ผลรอบล่าสุด', HISTORY_STATS(hist?.lastStats)],
      ]), openError(hist)),
      section({ title: 'แหล่งข้อมูล' }, kvList([
        ['เว็บต้นทาง', h('a', { href: safeHref(data.source.baseUrl), target: '_blank', rel: 'noopener noreferrer' }, data.source.baseUrl, ' ', icon('external'))],
        ['ระยะห่างระหว่างคำขอ', `อย่างน้อย ${int(data.source.minDelayMs)} มิลลิวินาที`],
      ]), h('p', { class: 'note', text: 'ดึงทีละ 1 คำขอ ไม่ยิงถี่ และบอกชื่อบอทตรงๆ เพื่อไม่รบกวนเว็บต้นทาง' })),
    ];
  };
  renderShell(ctx, pageFrame({ title: 'ตัวดึงข้อมูล', sub: 'สถานะการดึงผลจากเว็บต้นทาง' }, slot));
  fill(slot, () => api('/jobs'), render);
  ctx.every(30_000, () => fill(slot, () => api('/jobs'), render, { refresh: true }));
}

// ---------- users ----------

const signInItems = (email, password) => [
  { label: 'หน้าเข้าสู่ระบบ', value: `${location.origin}/admin` },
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
};
const FIELDS = { name: 'ชื่อ', role: 'สิทธิ์', isActive: 'สถานะ', allowedOrigins: 'เว็บที่อนุญาต', rateLimitPerMin: 'จำกัด/นาที' };
function showValue(field, v) {
  if (field === 'role') return ROLE_LABEL[v] ?? v;
  if (field === 'isActive') return v ? 'ใช้งาน' : 'ปิดใช้งาน';
  if (field === 'allowedOrigins') return v?.length ? v.join(', ') : 'ทุกเว็บ';
  if (field === 'rateLimitPerMin') return v == null ? 'ค่าเริ่มต้น' : int(v);
  return String(v ?? '–');
}
function changesText(details) {
  if (!details || typeof details !== 'object') return null;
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
      await api('/me/totp/enable', { method: 'POST', body: { code: fd.get('code') } });
      toast('เปิดใช้ 2FA แล้ว');
      await onDone();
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

function accountPage(ctx) {
  const u = S.me.user;
  const totpSlot = h('div', { class: 'stack' });
  const drawTotp = () => {
    if (S.me.user.totpEnabled) {
      const pw = input({ name: 'password', type: 'password', autocomplete: 'current-password', required: true });
      const form = h('form', { class: 'form', novalidate: true }, field('ยืนยันด้วยรหัสผ่าน', pw), formMsg(),
        h('button', { class: 'btn danger', type: 'submit' }, 'ปิด 2FA'));
      onSubmit(form, async (fd) => {
        await api('/me/totp/disable', { method: 'POST', body: { password: fd.get('password') } });
        await refreshMe();
        toast('ปิด 2FA แล้ว');
        drawTotp();
      });
      totpSlot.replaceChildren(h('div', { class: 'health' }, badge('ok', 'เปิดอยู่'), h('span', { text: 'ทุกครั้งที่เข้าสู่ระบบต้องใส่รหัสจากแอปในมือถือ' })), form);
    } else {
      totpSlot.replaceChildren(
        h('div', { class: 'health' }, badge('wait', 'ยังไม่เปิด'), h('span', { text: 'แนะนำให้เปิด เพื่อป้องกันกรณีรหัสผ่านรั่ว' })),
        h('button', {
          class: 'btn primary', type: 'button',
          on: { click: () => totpSlot.replaceChildren(totpSetup(async () => { await refreshMe(); drawTotp(); })) },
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
