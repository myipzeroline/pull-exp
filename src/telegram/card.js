// Text read (OCR) from a result card → lottery title, labelled numbers and the date pill.
import { isValidDateString } from '../lib/time.js';

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
const arabic = (s) => s.replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));

// label → field, tolerant of OCR slips in the vowels and tone marks (ตัว may read as ต้ว, ล่าง as ลาง)
const LABELS = [
  ['full', /เลข\s*บน/],
  ['top3', /3\s*ต.{0,2}ว\s*บน/],
  ['top2', /2\s*ต.{0,2}ว\s*บน/],
  ['bottom2', /2\s*ต.{0,2}ว\s*ล.{0,2}า.?ง/],
  ['first', /รางวัล\s*ที.{0,2}\s*1/],
  ['last2', /ท.{0,2}าย\s*2\s*ต/],
];
const CREDIT = /ผลรางวัลโดย|\.com\b/;
// OCR now and then reads a 0 as the letter o ("o8"): inside a run of digits it is a 0 (letters alone stay letters)
const zeros = (line) => line.replace(/(?<![A-Za-z\u0E00-\u0E7F])[0-9oO]{2,6}(?![A-Za-z\u0E00-\u0E7F])/g, (t) => (/\d/.test(t) ? t.replace(/[oO]/g, '0') : t));
const THAI = /[\u0E01-\u0E2E]/;

/** Drop decorations OCR reads before the name (e.g. "Hu", "y |") up to the first Thai letter. */
export const cleanTitle = (line) => line.replace(/^(?:[A-Za-z]{1,3}\b|[|\-–—:;.,'"`’”“•◇]+|\s)+(?=[\u0E00-\u0E7F])/, '').trim();

/**
 * @returns {{ title: string|null, fields: { full?, top3?, top2?, bottom2?, first?, last2? }, date: string|null, pending: boolean }}
 */
export function parseCard(text) {
  const lines = arabic(String(text ?? '')).split('\n').map((l) => zeros(l.trim())).filter(Boolean);
  const fields = {};
  let title = null;
  let pending = null; // a label whose number OCR put on the next line
  for (const line of lines) {
    const alone = /^[^\d\u0E00-\u0E7FA-Za-z]*(\d+)[^\d\u0E00-\u0E7FA-Za-z]*$/.exec(line);
    if (pending && alone) {
      if (fields[pending] === undefined) fields[pending] = alone[1];
      pending = null;
      continue;
    }
    pending = null;
    let labelled = false;
    for (const [field, re] of LABELS) {
      const m = re.exec(line);
      if (!m) continue;
      labelled = true;
      const digits = /\d+/.exec(line.slice(m.index + m[0].length));
      if (digits) {
        if (fields[field] === undefined) fields[field] = digits[0];
      } else {
        pending = field;
      }
      break;
    }
    if (labelled || title !== null || CREDIT.test(line) || !THAI.test(line)) continue;
    title = cleanTitle(line) || null;
  }
  const d = /(\d{1,2})\/(\d{1,2})\/(\d{2})(?!\d)/.exec(arabic(String(text ?? '')));
  let date = null;
  if (d) {
    const ymd = `${1957 + Number(d[3])}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`; // พ.ศ. 25yy → ค.ศ.
    if (isValidDateString(ymd)) date = ymd;
  }
  return { title, fields, date, pending: /รอผล/.test(String(text ?? '')) };
}
