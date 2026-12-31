// OCR end to end on a synthetic result card (rendered here: no third-party image in the repo).
// Run with `npm run test:ocr` (the first run downloads the Thai/English language data into data/tessdata).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createCardReader } from '../../src/telegram/ocr.js';
import { parseCard } from '../../src/telegram/card.js';
import { matchLottery } from '../../src/telegram/match.js';

const reader = createCardReader({ cachePath: 'data/tessdata' });
after(() => reader.close());

const FONT = "Thonburi, 'Sukhumvit Set', 'Noto Sans Thai', Loma, Garuda, sans-serif";
/** A card like the ones in the channel: dark red, gold title, boxed rows, a faint diagonal watermark. */
function card({ title, rows }) {
  const marks = Array.from({ length: 12 }, (_, i) =>
    `<text x="${(i % 4) * 260 - 40}" y="${Math.floor(i / 4) * 230 + 140}" transform="rotate(-25 ${(i % 4) * 260} ${Math.floor(i / 4) * 230 + 140})" font-size="34" fill="#9a2a22" font-family="${FONT}">example.com</text>`).join('');
  const boxes = rows.map(([label, value], i) => {
    const y = 300 + i * 130;
    return `<rect x="60" y="${y}" width="780" height="100" rx="22" fill="#6a120d" stroke="#d9a730" stroke-width="3"/>
      <text x="110" y="${y + 66}" font-size="44" font-weight="700" fill="#ffffff" font-family="${FONT}">${label}</text>
      <text x="800" y="${y + 70}" font-size="58" font-weight="800" fill="#f6c443" text-anchor="end" font-family="${FONT}">${value}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${360 + rows.length * 130}">
    <rect width="100%" height="100%" fill="#8f1d16"/>${marks}
    <text x="450" y="120" font-size="64" font-weight="800" fill="#f6c443" text-anchor="middle" font-family="${FONT}">${title}</text>
    <rect x="300" y="170" width="300" height="64" rx="32" fill="#6a120d" stroke="#d9a730" stroke-width="3"/>
    <text x="450" y="214" font-size="34" font-weight="700" fill="#ffffff" text-anchor="middle" font-family="${FONT}">31/12/69 | 10:35</text>
    ${boxes}
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

test('reads a stock card: title matches, numbers come out exact', { timeout: 120000 }, async () => {
  const { text } = await reader.read(await card({ title: 'หุ้น ฮั่งเส็ง VIP เช้า', rows: [['3ตัวบน', '484'], ['2ตัวล่าง', '80']] }));
  const parsed = parseCard(text);
  assert.deepEqual(parsed.fields, { top3: '484', bottom2: '80' }, text);
  const lotteries = [
    { slug: 'hs-vip-m', nameTh: 'ฮั่งเส็ง VIP เช้า', drawTime: '10:35' },
    { slug: 'hs-sp-m', nameTh: 'ฮั่งเส็งพิเศษ เช้า', drawTime: '10:35' },
  ];
  assert.equal(matchLottery(parsed.title, new Date('2026-12-31T10:36:00+07:00'), lotteries).slug, 'hs-vip-m', parsed.title);
});

test('reads a card with the full number', { timeout: 120000 }, async () => {
  const { text } = await reader.read(await card({ title: 'ฮานอย SVIP', rows: [['เลขบน', '07214'], ['3ตัวบน', '214'], ['2ตัวล่าง', '07']] }));
  assert.deepEqual(parseCard(text).fields, { full: '07214', top3: '214', bottom2: '07' }, text);
});

/**
 * A light card like another channel's, at the size they arrive (645 px wide): dark text on a pale gradient, the prize
 * one digit per box, then two small boxes side by side (label above value).
 */
function lightCard({ title, prize, top3, bottom2 }) {
  const digits = prize.split('').map((d, i) => `<rect x="${30 + i * 55}" y="185" width="47" height="65" rx="8" fill="#ffffff" stroke="#f0b8c0" stroke-width="2"/>
    <text x="${53 + i * 55}" y="234" font-size="40" fill="#7a1028" text-anchor="middle" font-family="${FONT}">${d}</text>`).join('');
  const small = [['3 ตัวบน', top3], ['2 ตัวล่าง', bottom2]].map(([label, value], i) => `<rect x="${30 + i * 88}" y="268" width="78" height="72" rx="8" fill="#ffffff" stroke="#f0b8c0" stroke-width="2"/>
    <text x="${69 + i * 88}" y="290" font-size="14" fill="#a02040" text-anchor="middle" font-family="${FONT}">${label}</text>
    <text x="${69 + i * 88}" y="325" font-size="26" fill="#5a1020" text-anchor="middle" font-family="${FONT}">${value}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="645" height="400">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fdf2f4"/><stop offset="1" stop-color="#fbe4e8"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="66" fill="#d81b48"/>
    <text x="70" y="42" font-size="20" fill="#ffffff" font-family="${FONT}">example.com</text>
    <text x="30" y="115" font-size="28" fill="#5a1020" font-family="${FONT}">${title}</text>
    <text x="30" y="137" font-size="15" fill="#b03050" font-family="${FONT}">งวดวันที่ 31 ธันวาคม 2569</text>
    <text x="30" y="172" font-size="15" fill="#b03050" font-family="${FONT}">รางวัลพิเศษ</text>
    ${digits}${small}<rect y="355" width="100%" height="45" fill="#f3dfe2"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

test('reads a light card: the prize in boxes, then 3 ตัวบน / 2 ตัวล่าง side by side', { timeout: 120000 }, async () => {
  const { text } = await reader.read(await lightCard({ title: 'หวยฮานอยปกติ', prize: '65294', top3: '294', bottom2: '80' }));
  assert.deepEqual(parseCard(text).fields, { full: '65294', top3: '294', bottom2: '80' }, text);
});

