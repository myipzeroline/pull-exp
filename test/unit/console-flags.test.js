import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FLAGS, flagFile } from '../../src/console/public/flags.js';

const PUBLIC = fileURLToPath(new URL('../../src/console/public/', import.meta.url));

// every `flag` value the source uses today (SELECT DISTINCT flag FROM lotteries, 2026-12-30)
const SOURCE_FLAGS = ['laos', 'vietnam', 'hong-kong', 'japan', 'china', 'united-states', 'germany', 'russia', 'united-kingdom',
  'thailand', 'singapore', 'south-korea', 'taiwan', 'australia', 'egypt', 'euro-union', 'india', 'macau', 'malaysia', 'roman'];

test('every flag the source uses has a Thai country name and an SVG file in the console', () => {
  for (const flag of SOURCE_FLAGS) {
    assert.ok(FLAGS[flag], `no mapping for "${flag}"`);
    const [, nameTh] = FLAGS[flag];
    assert.match(nameTh, /\p{Script=Thai}/u, `${flag} needs a Thai name`);
    assert.ok(existsSync(`${PUBLIC}${flagFile(flag)}`), `${flagFile(flag)} missing (npm run flags)`);
  }
});

test('flag SVGs are plain drawings: no scripts, handlers or external references', () => {
  for (const flag of SOURCE_FLAGS) {
    const svg = readFileSync(`${PUBLIC}${flagFile(flag)}`, 'utf8');
    assert.doesNotMatch(svg, /<script|\son\w+=|xlink:href="http|href="http|<foreignObject/i, `${flagFile(flag)} is not a plain drawing`);
  }
});

test('an unknown flag has no file instead of a broken image', () => {
  assert.equal(flagFile('atlantis'), null);
  assert.equal(flagFile(null), null);
});

test('the flag-icons MIT notice ships next to the flags', () => {
  assert.match(readFileSync(`${PUBLIC}flags-LICENSE.txt`, 'utf8'), /MIT License/);
});
