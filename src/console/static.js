import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// browser files only (server modules next to this file are never served)
export const CONSOLE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
// static and dynamic imports of another console module: import … from './x.js' / import('./x.js')
const IMPORT_RE = /(\bfrom\s*|\bimport\s*\(\s*)(['"])\.\/([\w.-]+\.js)\2/g;

export const CONSOLE_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "connect-src 'self'",
  "font-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

/**
 * The console single-page app: static files only (no data in the HTML), read once into memory.
 * Assets are linked with a content hash, so they are cached forever and still update on deploy;
 * a module's imports of other console modules get the target's hash too (a changed ui.js changes app.js's URL).
 */
export function registerConsoleStatic(app, { dir = CONSOLE_DIR } = {}) {
  const raw = new Map();
  for (const name of fs.readdirSync(dir)) if (TYPES[path.extname(name)]) raw.set(name, fs.readFileSync(path.join(dir, name)));

  const assets = new Map();
  const build = (name, chain = []) => {
    if (assets.has(name)) return assets.get(name);
    if (chain.includes(name)) throw new Error(`console modules import each other: ${[...chain, name].join(' -> ')}`);
    let body = raw.get(name);
    if (name.endsWith('.js')) {
      body = Buffer.from(body.toString('utf8').replace(IMPORT_RE, (whole, lead, quote, target) => (raw.has(target)
        ? `${lead}${quote}./${target}?v=${build(target, [...chain, name]).hash}${quote}`
        : whole)));
    }
    const asset = { body, type: TYPES[path.extname(name)], hash: crypto.createHash('sha256').update(body).digest('hex').slice(0, 12) };
    assets.set(name, asset);
    return asset;
  };
  for (const name of raw.keys()) build(name);

  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8')
    .replace(/__ASSET:([\w.-]+)__/g, (_, name) => `/admin/assets/${name}?v=${assets.get(name)?.hash ?? '0'}`);

  const page = async (req, reply) => reply
    .headers({ 'cache-control': 'no-store', 'content-security-policy': CONSOLE_CSP, 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' })
    .type('text/html; charset=utf-8')
    .send(html);
  app.get('/admin', { schema: { hide: true } }, page);
  app.get('/admin/', { schema: { hide: true } }, page);

  app.get('/admin/assets/:name', {
    schema: { hide: true, params: { type: 'object', properties: { name: { type: 'string', pattern: '^[\\w-]+\\.(js|css|svg)$' } } } },
  }, async (req, reply) => {
    const asset = assets.get(req.params.name);
    if (!asset) return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: 'ไม่พบไฟล์' } });
    return reply
      .headers({ 'cache-control': req.query?.v === asset.hash ? 'public, max-age=31536000, immutable' : 'no-cache', 'content-security-policy': CONSOLE_CSP })
      .type(asset.type)
      .send(asset.body);
  });
}
