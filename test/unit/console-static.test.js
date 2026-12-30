import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { registerConsoleStatic, CONSOLE_CSP } from '../../src/console/static.js';

const FIXTURE = fileURLToPath(new URL('../fixtures/console/', import.meta.url));

async function serve(dir = FIXTURE) {
  const app = Fastify();
  registerConsoleStatic(app, { dir });
  await app.ready();
  return app;
}
const assetUrl = (html, name) => html.match(new RegExp(`/admin/assets/${name.replace('.', '\\.')}\\?v=([0-9a-f]{12})`));

test('the console page is served with a strict CSP, never cached, with hashed asset links', async () => {
  const app = await serve();
  for (const url of ['/admin', '/admin/']) {
    const res = await app.inject(url);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /^text\/html/);
    assert.equal(res.headers['content-security-policy'], CONSOLE_CSP);
    assert.match(CONSOLE_CSP, /default-src 'none'/);
    assert.match(CONSOLE_CSP, /script-src 'self'/);
    assert.match(CONSOLE_CSP, /frame-ancestors 'none'/);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-robots-tag'], 'noindex');
    assert.ok(assetUrl(res.body, 'app.js'), 'app.js link is hashed');
    assert.ok(assetUrl(res.body, 'app.css'), 'app.css link is hashed');
    assert.ok(!res.body.includes('__ASSET:'));
  }
});

test('a hashed asset is cacheable forever; an unversioned one is revalidated', async () => {
  const app = await serve();
  const html = (await app.inject('/admin')).body;
  const [url] = assetUrl(html, 'app.js');
  const res = await app.inject(url);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /^text\/javascript/);
  assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.match(res.body, /from '\.\/ui\.js\?v=[0-9a-f]{12}'/, 'imports of console modules carry their hash too');
  assert.equal((await app.inject('/admin/assets/app.js')).headers['cache-control'], 'no-cache');
});

test('unknown assets are 404 and path tricks are refused', async () => {
  const app = await serve();
  assert.equal((await app.inject('/admin/assets/nope.js')).statusCode, 404);
  assert.notEqual((await app.inject('/admin/assets/..%2f..%2fpackage.json')).statusCode, 200);
  assert.notEqual((await app.inject('/admin/assets/index.html')).statusCode, 200, 'only js/css/svg are assets');
});

test('changing an imported module changes the importer\'s hash (no stale cache after deploy)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lt-console-'));
  try {
    cpSync(FIXTURE, dir, { recursive: true });
    const before = assetUrl((await (await serve(dir)).inject('/admin')).body, 'app.js')[1];
    writeFileSync(path.join(dir, 'ui.js'), "export const hello = () => 'changed';\n");
    const after = assetUrl((await (await serve(dir)).inject('/admin')).body, 'app.js')[1];
    assert.notEqual(after, before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
