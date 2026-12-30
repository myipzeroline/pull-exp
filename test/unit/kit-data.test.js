import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractKitData } from '../../src/source/kit-data.js';
import { KitDataNotFoundError, UnsupportedSyntaxError } from '../../src/source/errors.js';
import { kitHtmlFromSource as kitHtml } from '../helpers/kit-html.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');


test('extracts the layout and page node data from a real-shaped page', () => {
  const nodes = extractKitData(fixture('result-index.html'));
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].list.length, 3);
  assert.equal(nodes[0].list[0].th, 'รัฐบาลไทย');
  assert.equal(nodes[1].result[0].lottosName, 'dji');
  assert.equal(nodes[1].isSystemDown, false);
});

test('decodes devalue literal forms: void 0, negatives, \\u escapes, new Date', () => {
  const [data] = extractKitData(kitHtml('[{type:"data",data:{a:void 0,b:-1,c:"\\u003Cb\\u003E",d:new Date(0),"quoted-key":`t`},uses:{}}]'));
  assert.deepEqual(data, { a: undefined, b: -1, c: '<b>', d: '1970-01-01T00:00:00.000Z', 'quoted-key': 't' });
});

test('maps null and skip nodes to null', () => {
  const nodes = extractKitData(kitHtml('[null,{type:"skip"},{type:"data",data:{x:1},uses:{}}]'));
  assert.deepEqual(nodes, [null, null, { x: 1 }]);
});

test('never treats __proto__ keys as a prototype', () => {
  const [data] = extractKitData(kitHtml('[{type:"data",data:{__proto__:{polluted:true}},uses:{}}]'));
  assert.equal(Object.getPrototypeOf(data), Object.prototype);
  assert.deepEqual(Object.keys(data), ['__proto__']);
  assert.equal({}.polluted, undefined);
});

for (const [label, source] of [
  ['a function call', '[{type:"data",data:{x:alert(1)},uses:{}}]'],
  ['an identifier reference', '[{type:"data",data:{a:b},uses:{}}]'],
  ['an object spread', '[{type:"data",data:{...x},uses:{}}]'],
  ['a computed key', '[{type:"data",data:{[k]:1},uses:{}}]'],
  ['an IIFE', '[{type:"data",data:(function(){return 1}()),uses:{}}]'],
  ['a getter', '[{type:"data",data:{get a(){return 1}},uses:{}}]'],
  ['a template with expressions', '[{type:"data",data:{a:`${x}`},uses:{}}]'],
]) {
  test(`refuses to evaluate ${label}`, () => {
    assert.throws(() => extractKitData(kitHtml(source)), UnsupportedSyntaxError);
  });
}

test('throws KitDataNotFoundError when the page has no kit.start data', () => {
  assert.throws(() => extractKitData('<html><script>console.log(1)</script></html>'), KitDataNotFoundError);
  assert.throws(() => extractKitData('<html><body>Attention Required! | Cloudflare</body></html>'), KitDataNotFoundError);
});
