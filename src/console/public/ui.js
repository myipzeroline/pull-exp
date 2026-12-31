// UI toolkit for the zeroLotto console (ported from the owner's abateleg console).
// Every piece of data is inserted with textContent; the server enforces every permission again.

const SVGNS = 'http://www.w3.org/2000/svg';
const TZ = 'Asia/Bangkok';
export const $root = document.getElementById('root');
const $toast = document.getElementById('toast');

// ---------- DOM ----------

function build(el, attrs, kids) {
  if (attrs != null && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    kids.unshift(attrs);
    attrs = null;
  }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === 'ref') v(el);
      else if (['value', 'checked', 'disabled', 'selected', 'hidden'].includes(k) && k in el) el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false || kid === true) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
export const h = (tag, attrs, ...kids) => build(document.createElement(tag), attrs, kids);
export const s = (tag, attrs, ...kids) => build(document.createElementNS(SVGNS, tag), attrs, kids);
/** Children for append / replaceChildren: flattened, with null, false and true left out (like h()). */
export const nodes = (...kids) => kids.flat(Infinity).filter((k) => k != null && k !== false && k !== true);
export const safeHref = (url) => (/^(https?:\/\/|\/|#)/i.test(String(url ?? '')) ? String(url) : '#');

// ---------- formatting (Thai, Buddhist-era years, Bangkok time) ----------

const fmt = {
  date: new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }),
  dateLong: new Intl.DateTimeFormat('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }),
  dateTime: new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ }),
  time: new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: TZ }),
  clock: new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: TZ }),
  key: new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: TZ }),
  int: new Intl.NumberFormat('th-TH'),
};
const dayStart = (ymd) => new Date(`${ymd}T00:00:00+07:00`);
/** "29 ธ.ค. 2569" from "2026-12-29". */
export const dateTh = (ymd) => (ymd ? fmt.date.format(dayStart(ymd)) : '–');
/** "วันอังคารที่ 29 ธันวาคม 2569". */
export const dateLongTh = (ymd) => fmt.dateLong.format(dayStart(ymd));
export const dateTimeTh = (iso) => (iso ? fmt.dateTime.format(new Date(iso)) : '–');
export const timeTh = (iso) => (iso ? fmt.time.format(new Date(iso)) : '–');
/** "18:15" for something scheduled (no seconds). */
export const clockTh = (iso) => (iso ? fmt.clock.format(new Date(iso)) : '–');
export const int = (n) => fmt.int.format(Number(n ?? 0));
/** Today in Bangkok as YYYY-MM-DD. */
export const todayKey = () => fmt.key.format(new Date());
/** The Bangkok date of a moment, as YYYY-MM-DD. */
export const dayKey = (iso) => fmt.key.format(new Date(iso));
export function shiftDay(ymd, days) {
  const d = dayStart(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return fmt.key.format(d);
}
/** "32 วินาทีที่แล้ว" / "5 นาทีที่แล้ว" / "2 ชั่วโมงที่แล้ว" / a date. */
export function ago(iso) {
  if (!iso) return 'ยังไม่เคย';
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec} วินาทีที่แล้ว`;
  if (sec < 3600) return `${Math.floor(sec / 60)} นาทีที่แล้ว`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} ชั่วโมงที่แล้ว`;
  return dateTimeTh(iso);
}

/** "อีก 40 วินาที" / "อีก 5 นาที" / "อีก 5 ชั่วโมง 50 นาที" / a date, for something scheduled. */
export function inTime(iso) {
  if (!iso) return '–';
  const sec = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (sec <= 0) return 'เร็วๆ นี้';
  if (sec < 60) return `อีก ${sec} วินาที`;
  if (sec < 3600) return `อีก ${Math.round(sec / 60)} นาที`;
  if (sec < 86400) {
    const hours = Math.floor(sec / 3600);
    const mins = Math.round((sec % 3600) / 60);
    return `อีก ${hours} ชั่วโมง${mins ? ` ${mins} นาที` : ''}`;
  }
  return dateTimeTh(iso);
}

// ---------- API ----------

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
/** csrf: sent on every change; onAuthError(err) → true when it took over the screen (sign-in steps). */
export const session = { csrf: null, onAuthError: null };

export async function api(path, { method = 'GET', body, quiet = false } = {}) {
  const init = { method, headers: { accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' };
  if (method !== 'GET') {
    init.headers['content-type'] = 'application/json';
    init.headers['x-csrf-token'] = session.csrf ?? '';
    init.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(`/admin/api${path}`, init);
  } catch {
    throw new ApiError(0, 'network', 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const err = new ApiError(res.status, data.error?.code ?? 'error', data.error?.message ?? `เกิดข้อผิดพลาด (HTTP ${res.status})`);
  if (!quiet && session.onAuthError?.(err)) err.handled = true;
  throw err;
}

// ---------- feedback ----------

let toastTimer = null;
export function toast(text, { error = false } = {}) {
  $toast.textContent = text;
  $toast.classList.toggle('err', error);
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), error ? 5000 : 2600);
}
export const fail = (err) => {
  if (!err?.handled) toast(err?.message ?? 'เกิดข้อผิดพลาด', { error: true });
};
export function busy(btn, on) {
  if (!btn) return;
  btn.disabled = on;
  btn.setAttribute('aria-busy', on ? 'true' : 'false');
}
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('คัดลอกแล้ว');
    return true;
  } catch {
    toast('คัดลอกไม่ได้ ให้เลือกข้อความแล้วคัดลอกเอง', { error: true });
    return false;
  }
}

// ---------- icons (24×24 line icons drawn with currentColor) ----------

const ICONS = {
  dashboard: [['rect', { x: 3, y: 3, width: 7, height: 9, rx: 1.5 }], ['rect', { x: 14, y: 3, width: 7, height: 5, rx: 1.5 }],
    ['rect', { x: 14, y: 12, width: 7, height: 9, rx: 1.5 }], ['rect', { x: 3, y: 16, width: 7, height: 5, rx: 1.5 }]],
  ticket: [['path', { d: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z' }], ['path', { d: 'M14 5v2M14 11v2M14 17v2' }]],
  grid: [['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }],
    ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }]],
  key: [['circle', { cx: 7.5, cy: 15.5, r: 4.5 }], ['path', { d: 'M10.7 12.3 21 2M17 6l3 3M14 9l2 2' }]],
  activity: [['path', { d: 'M22 12h-4l-3 9L9 3l-3 9H2' }]],
  users: [['circle', { cx: 9, cy: 8, r: 4 }], ['path', { d: 'M2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1' }], ['path', { d: 'M16 3.5a4 4 0 0 1 0 8M22 21v-1a6 6 0 0 0-4-5.6' }]],
  log: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['path', { d: 'M14 2v6h6M8 13h8M8 17h8M8 9h2' }]],
  user: [['circle', { cx: 12, cy: 8, r: 4 }], ['path', { d: 'M4 21v-1a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v1' }]],
  search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'm20 20-3.6-3.6' }]],
  back: [['path', { d: 'm12 19-7-7 7-7M19 12H5' }]],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  copy: [['rect', { x: 9, y: 9, width: 12, height: 12, rx: 2 }], ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }]],
  menu: [['path', { d: 'M4 6h16M4 12h16M4 18h16' }]],
  x: [['path', { d: 'M18 6 6 18M6 6l12 12' }]],
  left: [['path', { d: 'm15 18-6-6 6-6' }]],
  right: [['path', { d: 'm9 18 6-6-6-6' }]],
  external: [['path', { d: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }]],
  shield: [['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }], ['path', { d: 'm9 12 2 2 4-4' }]],
  edit: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' }]],
  history: [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }], ['path', { d: 'M3 3v5h5' }], ['path', { d: 'M12 7v5l3 2' }]],
  lock: [['rect', { x: 4, y: 11, width: 16, height: 10, rx: 2 }], ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }]],
  unlock: [['rect', { x: 4, y: 11, width: 16, height: 10, rx: 2 }], ['path', { d: 'M8 11V7a4 4 0 0 1 7.8-1.3' }]],
  arrow: [['path', { d: 'M5 12h14M13 6l6 6-6 6' }]],
};
export function icon(name) {
  return s('svg', {
    class: 'icon', viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false',
  }, (ICONS[name] ?? []).map(([tag, attrs]) => s(tag, attrs)));
}

// ---------- dialogs ----------

let dialogSeq = 0;
export function modal({ title, content, actions = [], dismissable = true }) {
  const id = `dlg-${++dialogSeq}`;
  const dlg = h('dialog', { class: 'modal', 'aria-labelledby': id });
  const close = () => dlg.close();
  dlg.addEventListener('close', () => dlg.remove());
  if (!dismissable) dlg.addEventListener('cancel', (e) => e.preventDefault());
  dlg.append(h('div', { class: 'modal-body' },
    h('div', { class: 'modal-head' },
      h('h2', { id, text: title }),
      dismissable ? h('button', { class: 'btn quiet icon-only', type: 'button', 'aria-label': 'ปิด', on: { click: close } }, icon('x')) : null),
    content,
    actions.length ? h('div', { class: 'modal-foot' }, actions) : null));
  document.body.append(dlg);
  dlg.showModal();
  return { dlg, close };
}

export function confirmDialog(message, { title = 'ยืนยัน', confirm = 'ยืนยัน', danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v) => {
      answered = true;
      resolve(v);
      m.close();
    };
    const m = modal({
      title,
      content: h('p', { class: 'note', text: message }),
      actions: [
        h('button', { class: 'btn', type: 'button', on: { click: () => done(false) } }, 'ยกเลิก'),
        h('button', { class: `btn ${danger ? 'danger solid' : 'primary'}`, type: 'button', on: { click: () => done(true) } }, confirm),
      ],
    });
    m.dlg.addEventListener('close', () => {
      if (!answered) resolve(false);
    });
  });
}

export function secretBox(label, value, display = value) {
  return h('div', { class: 'secret' },
    h('span', { class: 'secret-label', text: label }),
    h('div', { class: 'secret-value' },
      h('code', { text: display }),
      h('button', { class: 'btn sm', type: 'button', on: { click: () => copy(value) } }, icon('copy'), 'คัดลอก')));
}

/** One-time secrets: shown once, never stored in the browser; one button copies everything. */
export function revealDialog({ title, intro, items, note, extra = null }) {
  const text = items.length === 1 ? items[0].value : items.map((it) => `${it.label}: ${it.value}`).join('\n');
  const label = items.length === 1 ? 'คัดลอก' : 'คัดลอกทั้งหมด';
  const copyBtn = h('button', {
    class: 'btn primary', type: 'button', autofocus: true,
    on: {
      click: async () => {
        if (!(await copy(text))) return;
        copyBtn.textContent = 'คัดลอกแล้ว';
        setTimeout(() => { copyBtn.textContent = label; }, 2000);
      },
    },
  }, label);
  const m = modal({
    title,
    dismissable: false,
    content: h('div', { class: 'stack' },
      intro ? h('p', { class: 'note', text: intro }) : null,
      items.map((it) => h('div', { class: 'secret' },
        h('span', { class: 'secret-label', text: it.label }),
        h('div', { class: 'secret-value' }, h('code', { text: it.value })))),
      extra,
      h('div', { class: 'callout warn', text: note ?? 'ข้อมูลนี้แสดงครั้งเดียว คัดลอกเก็บไว้ในที่ปลอดภัยก่อนปิดหน้าต่าง' })),
    actions: [h('button', { class: 'btn', type: 'button', on: { click: () => m.close() } }, 'เก็บไว้แล้ว ปิดหน้าต่าง'), copyBtn],
  });
  return m;
}

// ---------- forms ----------

/** Wires a form: disables the button while running, shows the server's message on failure. */
export function onSubmit(form, fn) {
  const msg = form.querySelector('.form-msg');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    if (msg) msg.textContent = '';
    busy(btn, true);
    try {
      await fn(new FormData(form));
    } catch (err) {
      if (err.handled) return;
      if (msg) msg.textContent = err.message;
      else fail(err);
    } finally {
      busy(btn, false);
    }
  });
}
export const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { text: label }), control, hint ? h('span', { class: 'hint', text: hint }) : null);
export const input = (attrs) => h('input', { class: 'inp', autocomplete: 'off', ...attrs });
export const formMsg = () => h('p', { class: 'form-msg', role: 'alert' });

// ---------- page building blocks ----------

export function pageFrame({ title, sub, crumb, actions, tab = null }, ...content) {
  return h('div', { class: 'page', 'data-tab': tab ?? (typeof title === 'string' ? title : '') },
    h('div', { class: 'page-head' },
      h('div', { class: 'titles' },
        crumb ? h('div', { class: 'crumb' }, crumb) : null,
        h('h1', title, sub ? h('span', { class: 'en' }, ` ${sub}`) : null)),
      actions ? h('div', { class: 'actions' }, actions) : null),
    content);
}

export function section({ title, sub, aside, flush = false, id }, ...content) {
  return h('section', { class: `section${flush ? ' flush' : ''}`, id },
    title ? h('div', { class: 'section-head' }, h('h2', title, sub ? h('span', { class: 'en', text: ` ${sub}` }) : null),
      aside ? h('div', { class: 'aside' }, aside) : null) : null,
    content);
}

export const skeleton = (n = 3) => h('div', { 'aria-busy': 'true', 'aria-label': 'กำลังโหลด' }, Array.from({ length: n }, () => h('div', { class: 'skel' })));
export const empty = (title, text, action = null) => h('div', { class: 'empty' }, h('strong', { text: title }), text ? h('span', { text }) : null, action);
export function errorBox(err, retry) {
  return h('div', { class: 'empty' }, h('strong', { text: 'โหลดข้อมูลไม่สำเร็จ' }), h('span', { text: err.message }),
    retry ? h('button', { class: 'btn sm', type: 'button', on: { click: retry } }, 'ลองใหม่') : null);
}

/** Loads data into a slot: skeleton on first load, keeps the old content dimmed on refresh. */
export async function fill(slot, load, render, { refresh = false } = {}) {
  if (refresh && slot.firstChild) slot.classList.add('loading');
  else slot.replaceChildren(skeleton());
  try {
    const data = await load();
    slot.replaceChildren(...nodes(render(data)));
  } catch (err) {
    if (!err.handled) slot.replaceChildren(errorBox(err, () => fill(slot, load, render)));
  } finally {
    slot.classList.remove('loading');
  }
}

/** A button with a small panel under it; a click elsewhere or Esc closes it. */
export function dropdown(name, { label, button, panel }) {
  const box = h('div', { class: 'menu-panel', role: 'menu', hidden: true }, panel);
  const btn = h('button', { class: 'btn menu-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': label }, button);
  const wrap = h('div', { class: 'menu', 'data-menu': name }, btn, box);
  const close = () => {
    box.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('click', outside, true);
    document.removeEventListener('keydown', onKey);
  };
  const outside = (e) => {
    if (!wrap.contains(e.target)) close();
  };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    close();
    btn.focus();
  };
  btn.addEventListener('click', () => {
    if (!box.hidden) return close();
    box.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', onKey);
    return undefined;
  });
  box.addEventListener('click', (e) => {
    if (e.target.closest('a, button')) close();
  });
  return wrap;
}

/** Status chip that always carries a word (never color alone). kind: ok | wait | err | info | idle */
export const badge = (kind, text) => h('span', { class: `badge${kind === 'idle' ? '' : ` b-${kind}`}`, text });

// ---------- notices: what changed in the system, top right (the bottom toast answers the user's own actions) ----------

let $notices = null;
const NOTICE_MS = 8000;
const MAX_NOTICES = 4;

/** Under the top bar, and under the page heading while it is on screen: its actions stay clickable. */
function placeNotices() {
  if (!$notices?.children.length) return;
  const bar = document.querySelector('.topbar')?.getBoundingClientRect();
  const head = document.querySelector('.page-head')?.getBoundingClientRect();
  const below = Math.max(bar?.bottom ?? 0, head && head.bottom > 0 ? head.bottom : 0);
  $notices.style.top = `${Math.round(below + 12)}px`;
}

/** A notice that stays 8 s (longer while pointed at or focused); clicking it opens `href`. */
export function notify({ kind = 'info', chip, title, text = '', href = null }) {
  if (!$notices) {
    $notices = h('div', { class: 'notices', role: 'region', 'aria-label': 'การแจ้งเตือน', 'aria-live': 'polite' });
    document.body.append($notices);
    addEventListener('scroll', placeNotices, { passive: true });
    addEventListener('resize', placeNotices, { passive: true });
  }
  let timer = null;
  const close = () => {
    clearTimeout(timer);
    item.classList.add('out');
    setTimeout(() => item.remove(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160);
  };
  const wait = (ms) => { clearTimeout(timer); timer = setTimeout(close, ms); };
  const main = h(href ? 'a' : 'div', { class: 'notice-main', href, on: href ? { click: close } : null },
    h('span', { class: 'notice-head' }, badge(kind, chip), h('strong', { class: 'notice-title', text: title })),
    text ? h('span', { class: 'notice-text', text }) : null);
  const item = h('div', { class: 'notice' }, main,
    h('button', { class: 'btn quiet icon-only notice-x', type: 'button', 'aria-label': 'ปิดการแจ้งเตือน', on: { click: close } }, icon('x')));
  item.addEventListener('mouseenter', () => clearTimeout(timer));
  item.addEventListener('mouseleave', () => wait(4000));
  item.addEventListener('focusin', () => clearTimeout(timer));
  item.addEventListener('focusout', () => wait(4000));
  $notices.prepend(item); // the newest on top
  while ($notices.children.length > MAX_NOTICES) $notices.lastElementChild.remove();
  placeNotices();
  wait(NOTICE_MS);
}
