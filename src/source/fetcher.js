import { setTimeout as delay } from 'node:timers/promises';
import { SourceError, SourceHttpError } from './errors.js';

const MAX_RETRY_AFTER_MS = 60000;
const noopLog = { warn() {}, debug() {} };

/**
 * A deliberately polite HTML fetcher for one source origin:
 * one request in flight, starts spaced by >= minDelayMs, honest User-Agent,
 * timeouts, and bounded retries (network / 429 / 5xx) with backoff or Retry-After.
 */
export function createFetcher({
  baseUrl,
  userAgent,
  minDelayMs,
  timeoutMs,
  retries,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => delay(ms),
  now = Date.now,
  log = noopLog,
}) {
  const origin = new URL(baseUrl).origin;
  let lastStart = -Infinity;
  let queue = Promise.resolve();

  async function waitForSlot() {
    const wait = lastStart + minDelayMs - now();
    if (wait > 0) await sleep(wait);
    lastStart = now();
  }

  async function fetchWithRetry(href) {
    for (let attempt = 0; ; attempt += 1) {
      await waitForSlot();
      let res;
      try {
        res = await fetchImpl(href, {
          headers: {
            'user-agent': userAgent,
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
            'accept-language': 'th,en;q=0.8',
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        if (attempt >= retries) throw new SourceError(`Network error fetching ${href}: ${err.message}`, { cause: err });
        const waitMs = 1000 * 2 ** attempt;
        log.warn({ url: href, attempt: attempt + 1, waitMs, err: err.message }, 'source request failed; retrying');
        await sleep(waitMs);
        continue;
      }

      if (res.ok) return await res.text();

      await res.body?.cancel().catch(() => {});
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= retries) throw new SourceHttpError(res.status, href);
      const waitMs = retryAfterMs(res.headers.get('retry-after'), now) ?? 1000 * 2 ** attempt;
      log.warn({ url: href, status: res.status, attempt: attempt + 1, waitMs }, 'source returned retryable status; retrying');
      await sleep(waitMs);
    }
  }

  /** GET a path (or absolute URL on the same origin) and resolve with the response body text. */
  function getHtml(pathOrUrl) {
    const url = new URL(pathOrUrl, `${origin}/`);
    if (url.origin !== origin) {
      return Promise.reject(new SourceError(`Refusing to fetch outside ${origin}: ${url.href}`));
    }
    const run = queue.then(() => fetchWithRetry(url.href));
    queue = run.catch(() => {});
    return run;
  }

  return { getHtml };
}

function retryAfterMs(header, now) {
  if (!header) return null;
  const seconds = Number(header);
  let ms;
  if (Number.isFinite(seconds)) ms = seconds * 1000;
  else {
    const at = Date.parse(header);
    if (Number.isNaN(at)) return null;
    ms = at - now();
  }
  return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}
