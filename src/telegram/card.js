// Text read (OCR) from a result card → lottery title, labelled numbers and the date pill.
import { isValidDateString } from '../lib/time.js';

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
const arabic = (s) => s.replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));

// label → field, tolerant of OCR slips in the vowels and tone marks (ตัว may read as ต้ว, ล่าง as ลาง or ถ่าง)
const LABELS = [
  ['full', /เลข\s*บน/],
  ['full', /ราง\s*ว.{0,2}\s*พ.{0,2}เศษ/], // รางวัลพิเศษ (read as รางวัลพเศษ, รางวัดพิเศษ)
  ['top3', /3\s*ต.{0,2}ว\s*บน/],
  ['top2', /2\s*ต.{0,2}ว\s*บน/],
  ['bottom2', /2\s*ต.{0,2}ว\s*[ลถ].{0,2}า.?ง/],
  ['first', /รางวัล\s*ที.{0,2}\s*1/],
  ['last2', /ท.{0,2}าย\s*2\s*ต/],
].map(([field, re]) => [field, new RegExp(re.source, 'g')]);
const JOINED = new Set(['full', 'first']); // a prize shown one digit per box: OCR may space the digits out
const CREDIT = /ผลรางวัลโดย|\.com\b/;
const THAI = /[\u0E01-\u0E2E]/;
const LETTER = /[\u0E00-\u0E7FA-Za-z]/;
// OCR now and then reads a 0 as the letter o ("o8"): inside a run of digits it is a 0 (letters alone stay letters)
const zeros = (line) => line.replace(/(?<![A-Za-z\u0E00-\u0E7F])[0-9oO]{2,6}(?![A-Za-z\u0E00-\u0E7F])/g, (t) => (/\d/.test(t) ? t.replace(/[oO]/g, '0') : t));
const runs = (s) => s.match(/\d+/g) ?? [];

/** Drop decorations OCR reads before the name (e.g. "Hu", "y |") up to the first Thai letter. */
export const cleanTitle = (line) => line.replace(/^(?:[A-Za-z]{1,3}\b|[|\-–—:;.,'"`’”“•◇]+|\s)+(?=[\u0E00-\u0E7F])/, '').trim();

/** The labels on one line, in reading order, each with the text up to the next label. */
function labelsIn(line) {
  const found = [];
  for (const [field, re] of LABELS) {
    for (const m of line.matchAll(re)) found.push({ field, start: m.index, end: m.index + m[0].length });
  }
  found.sort((a, b) => a.start - b.start);
  const kept = found.filter((f, i) => i === 0 || f.start >= found[i - 1].end);
  return kept.map((f, i) => ({ field: f.field, after: line.slice(f.end, kept[i + 1]?.start ?? line.length) }));
}

/**
 * @returns {{ title: string|null, fields: { full?, top3?, top2?, bottom2?, first?, last2? }, date: string|null, pending: boolean }}
 */
export function parseCard(text) {
  const lines = arabic(String(text ?? '')).split('\n').map((l) => zeros(l.trim())).filter(Boolean);
  const fields = {};
  const set = (field, value) => { if (value && fields[field] === undefined) fields[field] = value; };
  let title = null;
  // labels whose numbers OCR put on the following lines (a row of labels, then a row of values), and those lines
  let waiting = [];
  let values = [];
  const flush = () => {
    if (waiting.length && values.length) {
      let got;
      if (waiting.length === 1 && JOINED.has(waiting[0])) got = [values[0].join('')];
      else if (values.length === 1 && values[0].length === waiting.length) got = values[0]; // "294   80"
      else got = values.map((r) => (r.length === 1 ? r[0] : null));
      // as many values as labels: in order; fewer: they belong to the last labels (one before them has none); more: unclear
      if (got.length <= waiting.length) got.forEach((v, i) => set(waiting[waiting.length - got.length + i], v));
    }
    waiting = [];
    values = [];
  };
  for (const line of lines) {
    if (!LETTER.test(line) && /\d/.test(line)) {
      if (waiting.length) values.push(runs(line));
      continue;
    }
    const labels = labelsIn(line);
    if (!labels.length) {
      flush();
      if (title === null && THAI.test(line) && !CREDIT.test(line) && !/^งวด/.test(line)) title = cleanTitle(line) || null;
      continue;
    }
    if (values.length) flush();
    for (const { field, after } of labels) {
      const head = JOINED.has(field) ? /^[^\u0E00-\u0E7FA-Za-z]*/.exec(after)[0] : after;
      const digits = JOINED.has(field) ? runs(head).join('') : runs(after)[0];
      if (digits) set(field, digits);
      else waiting.push(field);
    }
  }
  flush();
  const d = /(\d{1,2})\/(\d{1,2})\/(\d{2})(?!\d)/.exec(arabic(String(text ?? '')));
  let date = null;
  if (d) {
    const ymd = `${1957 + Number(d[3])}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`; // พ.ศ. 25yy → ค.ศ.
    if (isValidDateString(ymd)) date = ymd;
  }
  return { title, fields, date, pending: /รอผล/.test(String(text ?? '')) };
}

const MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const CAPTION_DATE = new RegExp(`งวดวันที่?\\s*(\\d{1,2})\\s*(${MONTHS.join('|')})\\s*(\\d{4})`);

/** The text under a post ("ผลหวยลาวมงคลออกแล้ว · งวดวันที่ 31 ธันวาคม 2569"): lottery name and draw date, or null. */
export function parseCaption(text) {
  const s = arabic(String(text ?? ''));
  const name = /ผลหวย\s*(.+?)\s*ออกแล้ว/.exec(s)?.[1]?.trim() || null;
  const d = CAPTION_DATE.exec(s);
  let date = null;
  if (d) {
    const ymd = `${Number(d[3]) - 543}-${String(MONTHS.indexOf(d[2]) + 1).padStart(2, '0')}-${d[1].padStart(2, '0')}`; // พ.ศ. → ค.ศ.
    if (isValidDateString(ymd)) date = ymd;
  }
  return name || date ? { name, date } : null;
}

