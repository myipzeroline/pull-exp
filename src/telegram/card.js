// Text read (OCR) from a result card → lottery title, labelled numbers and the date pill.
import { isValidDateString } from '../lib/time.js';

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
const arabic = (s) => s.replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));

// label → field, tolerant of OCR slips in the vowels and tone marks (ตัว may read as ต้ว or ด้ว, ล่าง as ลาง or ถ่าง)
const T = '[ตด].{0,2}ว'; // ตัว
const LABELS = [
  ['full', /เลข\s*บน/],
  ['full', /ราง\s*ว.{0,2}\s*พ.{0,2}เศษ/], // รางวัลพิเศษ (read as รางวัลพเศษ, รางวัดพิเศษ)
  ['full', new RegExp(`ท.{0,2}าย\\s*4\\s*${T}`)], // เลขท้าย 4 ตัว
  ['top3', new RegExp(`3\\s*${T}\\s*บน`)],
  ['top3', new RegExp(`ท.{0,2}าย\\s*3\\s*${T}`)], // เลขท้าย 3 ตัว
  ['top3', new RegExp(`3\\s*${T}(?!\\s*[ลถ])`)], // "lave 3 ตัว": เลขท้าย 3 ตัว with the first word misread
  ['top2', new RegExp(`2\\s*${T}\\s*บน`)],
  ['bottom2', new RegExp(`2\\s*${T}\\s*[ลถ].{0,2}า.?ง`)],
  ['first', /รางวัล\s*ที.{0,2}\s*1/],
  ['last2', new RegExp(`ท.{0,2}าย\\s*2\\s*${T}`)],
].map(([field, re]) => [field, new RegExp(re.source, 'g')]);
// "2 ตัวล่าง" on a pale card is often read as "2 Maw", "2 drawn", "2 aw": a 2 and a few Latin letters alone on a line
const GARBLED_BOTTOM = /^[^\dA-Za-z\u0E00-\u0E7F]*2\s*[A-Za-z]{2,8}[^\dA-Za-z\u0E00-\u0E7F]*$/;
const JOINED = new Set(['full', 'first']); // a prize shown one digit per box: OCR may space the digits out
const CREDIT = /ผลรางวัลโดย|\.com\b/;
const THAI = /[\u0E01-\u0E2E]/;
const LETTER = /[\u0E00-\u0E7FA-Za-z]/;
const runs = (s) => s.match(/\d+/g) ?? [];
// a number token: digits only (a letter inside, e.g. "o8", makes it unreadable: that "o" was a 9 on one real card)
const NUMBER_TOKEN = /^[^\dA-Za-z\u0E00-\u0E7F]*(\d+)[^\dA-Za-z\u0E00-\u0E7F]*$/;
const EXPECTED = { top3: 3, top2: 2, bottom2: 2, last2: 2 }; // digits each box holds

/** Drop decorations OCR reads before the name (e.g. "Hu", "y |") up to the first Thai letter. */
export const cleanTitle = (line) => line.replace(/^(?:[A-Za-z]{1,3}\b|[|\-–—:;.,'"`’”“•◇]+|\s)+(?=[\u0E00-\u0E7F])/, '').trim();

/** The labels on one line, in reading order, each with the text up to the next label. */
function labelsIn(line) {
  const found = [];
  for (const [field, re] of LABELS) {
    for (const m of line.matchAll(re)) found.push({ field, start: m.index, end: m.index + m[0].length });
  }
  if (!found.length && GARBLED_BOTTOM.test(line)) return [{ field: 'bottom2', after: '' }];
  found.sort((a, b) => a.start - b.start);
  const kept = [];
  for (const f of found) if (!kept.length || f.start >= kept[kept.length - 1].end) kept.push(f);
  return kept.map((f, i) => ({ field: f.field, after: line.slice(f.end, kept[i + 1]?.start ?? line.length) }));
}

/**
 * @returns {{ title: string|null, fields: { full?, top3?, top2?, bottom2?, first?, last2? }, date: string|null, pending: boolean }}
 */
export function parseCard(text) {
  const lines = arabic(String(text ?? '')).split('\n').map((l) => l.trim()).filter(Boolean);
  const fields = {};
  const set = (field, value) => { if (value && fields[field] === undefined) fields[field] = value; };
  let title = null;
  // labels whose numbers OCR put on the following lines (a row of labels, then a row of values), and those lines
  let waiting = [];
  let values = [];
  const flush = () => {
    if (waiting.length && values.length) {
      let got;
      // one label: its digits however OCR spaced the boxes ("4 6 3"), or split them over lines in pieces ("1 / 4 / 9 6");
      // whole numbers on several lines ("739 / 68") are not one number: unclear
      if (waiting.length === 1) got = values.length === 1 || values.flat().every((r) => r.length <= 2) ? [values.flat().join('')] : [];
      else if (values.length === 1 && values[0].length === waiting.length) got = values[0]; // "294   80"
      else got = values.map((r) => r.join('')); // one line per label (its boxes possibly spaced)
      // a label row read out of order ("2 ตัวล่าง" before "3 ตัวบน"): 3 digits go to 3 ตัวบน, 2 digits to 2 ตัวล่าง
      if (waiting.length === 2 && got.length === 2) {
        const fits = (order) => order.every((v, i) => !EXPECTED[waiting[i]] || v.length === EXPECTED[waiting[i]]);
        if (!fits(got) && fits([got[1], got[0]])) got = [got[1], got[0]];
      }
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
      if (!/\d/.test(after)) {
        waiting.push(field); // its number comes on a later line
        continue;
      }
      // the number on the same line; one with a letter inside is unreadable (and no later line is taken for it)
      const digits = JOINED.has(field)
        ? runs(/^[^\u0E00-\u0E7FA-Za-z]*/.exec(after)[0]).join('')
        : NUMBER_TOKEN.exec(after.trim().split(/\s+/).find((t) => /\d/.test(t)) ?? '')?.[1];
      if (digits) set(field, digits);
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

