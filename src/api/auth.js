import { TtlCache } from '../lib/ttl-cache.js';
import { hashKey } from '../db/api-keys-repo.js';
import { ApiError } from './errors.js';

const KEY_CACHE_MS = 60000; // a revoked key stops working within a minute
const USAGE_FLUSH_MS = 60000;
// Unknown keys cost a DB lookup and are rejected before the per-key rate limiter runs,
// so cap how many distinct unknown keys one IP may try per minute.
const MAX_INVALID_KEYS_PER_MIN = 30;
const FAILURE_WINDOW_MS = 60000;

const isProtectedPath = (url) => {
  const path = url.split('?')[0];
  return path.startsWith('/v1/') && path !== '/v1/health';
};

/**
 * API-key authentication for /v1/* (except /v1/health), registered on the root instance.
 * Key: `x-api-key` header or `api_key` query. Keys may be limited to a list of website origins.
 * Usage counters are kept in memory and written to the DB every minute and on shutdown.
 */
export function registerAuth(app, { config, repos, now }) {
  const keyCache = new TtlCache({ ttlMs: KEY_CACHE_MS, max: 5000, now: () => now().getTime() });
  const usage = new Map();
  const failures = new Map(); // ip -> { count, resetAt }

  const failureEntry = (ip) => {
    const t = now().getTime();
    let entry = failures.get(ip);
    if (!entry || entry.resetAt <= t) {
      if (failures.size > 10000) for (const [k, v] of failures) if (v.resetAt <= t) failures.delete(k);
      entry = { count: 0, resetAt: t + FAILURE_WINDOW_MS };
      failures.set(ip, entry);
    }
    return entry;
  };

  async function lookup(key, ip) {
    const hash = hashKey(key);
    const cached = keyCache.get(hash);
    if (cached !== undefined) return cached;
    if (failureEntry(ip).count >= MAX_INVALID_KEYS_PER_MIN) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many invalid API keys from this address; try again in a minute');
    }
    return keyCache.wrap(hash, KEY_CACHE_MS, () => repos.apiKeys.findActiveByKey(key));
  }

  app.decorateRequest('apiKey', null);

  app.addHook('onRequest', async (request) => {
    if (request.method === 'OPTIONS' || !isProtectedPath(request.url)) return;

    const raw = request.headers['x-api-key'] ?? request.query?.api_key;
    const provided = String((Array.isArray(raw) ? raw[0] : raw) ?? '').trim();
    if (!provided) {
      if (config.api.requireApiKey) {
        throw new ApiError(401, 'API_KEY_REQUIRED', 'API key required: send it in the x-api-key header or the api_key query parameter');
      }
      return;
    }

    const apiKey = await lookup(provided, request.ip);
    if (!apiKey) {
      failureEntry(request.ip).count += 1;
      throw new ApiError(401, 'INVALID_API_KEY', 'The API key is invalid or has been revoked');
    }

    const origin = request.headers.origin;
    if (origin && apiKey.allowedOrigins.length && !apiKey.allowedOrigins.includes(origin)) {
      throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'This API key is not allowed on this website');
    }

    request.apiKey = apiKey;
    const entry = usage.get(apiKey.id) ?? { id: apiKey.id, count: 0, lastUsedAt: null };
    entry.count += 1;
    entry.lastUsedAt = now();
    usage.set(apiKey.id, entry);
  });

  async function flushUsage() {
    if (!usage.size) return;
    const entries = [...usage.values()];
    usage.clear();
    try {
      await repos.apiKeys.addUsage(entries);
    } catch (err) {
      app.log.warn({ err: err.message }, 'could not record API key usage');
    }
  }

  const timer = setInterval(flushUsage, USAGE_FLUSH_MS);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await flushUsage();
  });
}
