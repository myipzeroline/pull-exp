import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCaption, parseCard } from '../../src/telegram/card.js';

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

test('a letter inside a number makes it unreadable: an "o" from OCR was a 0 on one card and a 9 on another', () => {
  const card = parseCard('ลาว HD\nล 3ตัวบน\n657 |\nล  2ตัวล่าง\no8 |\nผลรางวัลโดย example.com');
  assert.deepEqual(card.fields, { top3: '657' }, '"o8" was 98 on that card: not read as 08');
  assert.equal(parseCard('ลาวพิเศษ\n3ตัวบน 6O7\n2ตัวล่าง 65').fields.top3, undefined);
  assert.equal(parseCard('ฮานอย VIP\n3ตัวบน 514\n2ตัวล่าง 65').title, 'ฮานอย VIP', 'names are left alone');
  assert.equal(parseCard('ลาวพิเศษ\n3ตัวบน 514\n2ตัวล่าง oo').fields.bottom2, undefined, 'letters only: not a number');
});

// real Tesseract output of a light card from another channel: the prize in boxes, then labels in a row, then values in a row
const ROW = 'ผ example.com\nงวดที 64 จาก 90 ของวันน๊\nหวยฮานอยปกติ\nงวดวันที 31 ธันวาคม 2569\nรางวัลพิเศษ\n6 52 9 4\n3 ตัวบน\n2 ตัวล่าง\n294\n80\nตรวจผลย้อนหลังทุกหวยได้ที example.com';

test('a card with the prize in boxes and the labels side by side: values are taken in order', () => {
  assert.deepEqual(parseCard(ROW), { title: 'หวยฮานอยปกติ', fields: { full: '65294', top3: '294', bottom2: '80' }, date: null, pending: false });
  const zero = 'หวยลาวซูเปอร์\nงวดวันท์ 31 ธนวาคม 2569\nรางวัดพิเศษ\nO77 29\n3 ตัวบน\n2 ตัวถ่าง\n729\n77';
  assert.deepEqual(parseCard(zero).fields, { top3: '729', bottom2: '77' }, 'a prize box read as O is unreadable; ล read as ถ is fine');
  assert.deepEqual(parseCard('ทดสอบ\n3 ตัวบน  2 ตัวล่าง\n294   80').fields, { top3: '294', bottom2: '80' }, 'both rows on one line each');
  const garbled = 'หวยสลาวมงคล\nรางวัลพเศษ\n6 8 8 739\n3 ตด้วบน\n2 aw\n739\n68';
  assert.deepEqual(parseCard(garbled).fields, { full: '688739', top3: '739', bottom2: '68' }, '"2 aw": the 2 ตัวล่าง label read as Latin letters');
  assert.deepEqual(parseCard('หวยสลาวมงคล\nรางวัลพเศษ\n6 8 8 739\n3 ตด้วบน\nสวัสดี\n739\n68').fields, { full: '688739' }, 'a line it cannot place: nothing is guessed');
  assert.deepEqual(parseCard('ทดสอบ\n2ตัวล่าง\n739\n68').fields, {}, 'more numbers than labels: unclear');
});

test('the caption under a post names the lottery and its draw date', () => {
  const caption = '🎰 ผลหวยลาวมงคลออกแล้ว\nงวดวันที่ 31 ธันวาคม 2569\n📊 งวดที่ 63 จาก 90 ของวันนี้\n👉 ดูผลรางวัลทั้งหมด';
  assert.deepEqual(parseCaption(caption), { name: 'ลาวมงคล', date: '2026-12-31' });
  assert.deepEqual(parseCaption('ผลหวยฮานอยปกติออกแล้ว'), { name: 'ฮานอยปกติ', date: null });
  assert.equal(parseCaption(''), null);
  assert.equal(parseCaption('สวัสดีปีใหม่'), null);
});

// real OCR of another channel's cards (the site name replaced): ตัว read as ด้ว, boxes spaced out or split over lines,
// "2 ตัวล่าง" read as Latin letters, a label row read right to left, another layout (เลขท้าย 4 / 3 / 2 ตัว)
test('real pale cards: the slips OCR makes on them are read through, and checked', () => {
  const read = (lines) => parseCard(lines.join('\n')).fields;
  assert.deepEqual(read(['หวยหุ้นอังกฤษ VISA', '3 ด้วบน', '4 6 3', '2 ตัวล่าง', '21']), { top3: '463', bottom2: '21' });
  assert.deepEqual(read(['หวยฮานอยอาเซียน', 'รางวัลพิเศษ', '2 8 6 1', '3', '3 ตัวบน', '2 drawn', '613', '91']), { full: '28613', top3: '613', bottom2: '91' });
  assert.deepEqual(read(['หวยลาว HD', 'รางวัลพิเศษ', '9 8 6 57', '3 ตัวบน', '2 Maw', '657', '98']), { full: '98657', top3: '657', bottom2: '98' });
  assert.deepEqual(read(['หวยลาว Extra', 'รางวัลพิเศษ', '4 0 8 6 4', '2 ตัวล่าง', '3 ตด้วนน', '864', '40']), { full: '40864', top3: '864', bottom2: '40' },
    'a label row read right to left: 3 digits are 3 ตัวบน, 2 digits are 2 ตัวล่าง');
  assert.deepEqual(read(['หวยลาวพัฒนา', 'เลขท้าย 4 ตัว', '1', '4', '9 6', 'lave 3 ตัว', 'เลขท้าย 2 ตัว', '496', '96']), { full: '1496', top3: '496', last2: '96' });
  assert.deepEqual(read(['หวยหุ้นรัสเซียพิเศษ', '3 ด้วบน', '7 0 2', '2 ตัวล่าง', '1']), { top3: '702', bottom2: '1' }, 'a digit OCR lost: the length check rejects it later');
});

