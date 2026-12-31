import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCard } from '../../src/telegram/card.js';

// real Tesseract output (sparse text) of three result cards
const ST = 'y |\n\nหุ้นฮังเสิง ST เช้า\n\n๐ 3ต้วบน 182\n\n๑ 2ตัวล่าง 19\n\nผลรางวัลโดย example.com\n๑211:00.';
const VIP = 'Hu ฮังเสิง VIP เชซ้า\n๐ 3ต้วบน 484\n๑ 2ตัวล่าง 80 ผลรางวัลโดย example.com ๐๑๐3 10:36”';
const SPECIAL = 'HU ฮอังเสิงพิเศษ เชซ้า\n\n๐ 3ต้วบน 337\n\n๑ 2ตัวล่าง 55\n\nผลรางวัลโดย example.com ๐๑๐3 10:35';

test('reads the title and the numbers from real OCR text, ignoring decorations and the credit line', () => {
  assert.deepEqual(parseCard(ST), { title: 'หุ้นฮังเสิง ST เช้า', fields: { top3: '182', bottom2: '19' }, date: null, pending: false });
  assert.deepEqual(parseCard(VIP), { title: 'ฮังเสิง VIP เชซ้า', fields: { top3: '484', bottom2: '80' }, date: null, pending: false });
  assert.deepEqual(parseCard(SPECIAL).fields, { top3: '337', bottom2: '55' });
});

test('full number, top 2 and a date pill', () => {
  const card = parseCard('ลาวสตาร์ VIP\n31/12/69 | 22:00\nเลขบน 72421\n3 ตัวบน 421\n2 ตัวบน 21\n2 ตัวล่าง 72');
  assert.deepEqual(card, { title: 'ลาวสตาร์ VIP', fields: { full: '72421', top3: '421', top2: '21', bottom2: '72' }, date: '2026-12-31', pending: false });
});

test('government style labels', () => {
  const card = parseCard('รัฐบาลไทย\nรางวัลที่ 1 605203\nเลขท้าย 2 ตัว 01');
  assert.deepEqual(card.fields, { first: '605203', last2: '01' });
});

test('a card still waiting for its result says so', () => {
  const card = parseCard('ฮานอยสตาร์\n| ๑ 3ตัวบน\nรอผล |\n|  ๑ 2ตัวล่าง\n15 |\nผลรางวัลโดย example.com');
  assert.equal(card.pending, true);
  assert.equal(parseCard('ลาวพิเศษ\n3ตัวบน 514\n2ตัวล่าง 65').pending, false);
});

test('a card without numbers gives no fields', () => {
  assert.deepEqual(parseCard('ประกาศ\nวันนี้งดออกผล').fields, {});
});

test('the number may come on the line after its label (sparse OCR splits a wide row)', () => {
  const split = 'หุ้น ฮังเส็ง VIP เช้า\n\n[ 3ตัวบน\n\n484 |\n\n( 2ตัวล่าง\n\n80 |';
  assert.deepEqual(parseCard(split), { title: 'หุ้น ฮังเส็ง VIP เช้า', fields: { top3: '484', bottom2: '80' }, date: null, pending: false });
  // a label left without its number does not take a later label's line
  assert.deepEqual(parseCard('ทดสอบ\n3ตัวบน\n2ตัวล่าง\n80').fields, { bottom2: '80' });
});

test('a 0 that OCR read as the letter o inside a number still counts (o8 → 08)', () => {
  const card = parseCard('ลาว HD\nล 3ตัวบน\n657 |\nล  2ตัวล่าง\no8 |\nผลรางวัลโดย example.com');
  assert.deepEqual(card.fields, { top3: '657', bottom2: '08' });
  assert.equal(parseCard('ลาวพิเศษ\n3ตัวบน 6O7\n2ตัวล่าง 65').fields.top3, '607');
  assert.equal(parseCard('ลาวพิเศษ\n3ตัวบน 514\n2ตัวล่าง oo').fields.bottom2, undefined, 'letters only: not a number');
  assert.equal(parseCard('ฮานอย VIP\n3ตัวบน 514\n2ตัวล่าง 65').title, 'ฮานอย VIP', 'names are left alone');
});
