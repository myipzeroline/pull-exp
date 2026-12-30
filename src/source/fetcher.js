import { setTimeout as delay } from 'node:timers/promises';
import { SourceBlockedError, SourceError, SourceHttpError } from './errors.js';

const MAX_RETRY_WAIT_MS = 60_000;
const PAUSE_BASE_MS = 15 * 60_000;
const PAUSE_MAX_MS = 6 * 3_600_000;
// Cloudflare's interstitial ("Just a moment...") and block pages
const CHALLENGE_RE = /<title>\s*(just a moment|attention required)|cf-chl|challenge-platform/i;
const noopLog = { warn() {}, debug() {} };

/**
 * A deliberately polite HTML fetcher for one source origin:
 * - one request in flight; starts spaced a random minDelayMs–2×minDelayMs apart (never a fixed beat);
 * - honest User-Agent, timeouts, bounded retries for network errors and passing 5xx;
 * - when the source pushes back (429, 403, a challenge page, or 503 with a long Retry-After) every request
 *   pauses: at least Retry-After, else 15 min doubling per repeat up to 6 h; a success resets it.
 *   Nothing is sent while paused — we wait it out, never try to get around it.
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
  random = Math.random,
  log = noopLog,
}) {
  const origin = new URL(baseUrl).origin;
  let lastStart = -Infinity;
  let queue = Promise.resolve();
  let pause = null; // { until, reason, status }
  let streak = 0; // consecutive push-backs

  const paused = () => pause !== null && pause.until > now();
  const pausedError = (url) => new SourceBlockedError({ status: pause.status, url, reason: pause.reason, until: pause.until });

  async function waitForSlot() {
    const wait = lastStart + minDelayMs * (1 + random()) - now();
    if (wait > 0) await sleep(wait);
    lastStart = now();
  }

  function pushBack(status, reason, retryAfter, url) {
    const backoff = Math.min(PAUSE_MAX_MS, PAUSE_BASE_MS * 2 ** streak);
    const ms = Math.min(PAUSE_MAX_MS, Math.max(backoff, retryAfter ?? 0) * (1 + 0.25 * random()));
    streak += 1;
    pause = { until: now() + Math.round(ms), reason, status };
    log.warn({ url, status, reason, pauseMs: Math.round(ms), until: new Date(pause.until).toISOString() }, 'source pushed back; pausing all requests');
    return pausedError(url);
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
        const waitMs = 1000 * 2 ** attempt * (1 + random());
        log.warn({ url: href, attempt: attempt + 1, waitMs, err: err.message }, 'source request failed; retrying');
        await sleep(waitMs);
        continue;
      }

      if (res.ok) {
        streak = 0;
        pause = null;
        return await res.text();
      }

      const { status } = res;
      const retryAfter = retryAfterMs(res.headers.get('retry-after'), now);
      let body = '';
      if (status === 403 || status === 503) body = await res.text().catch(() => '');
      else await res.body?.cancel().catch(() => {});

      if (res.headers.get('cf-mitigated') === 'challenge' || CHALLENGE_RE.test(body)) throw pushBack(status, 'challenge', retryAfter, href);
      if (status === 429) throw pushBack(status, 'rate_limited', retryAfter, href);
      if (status === 403) throw pushBack(status, 'forbidden', retryAfter, href);
      if (status === 503 && retryAfter !== null && retryAfter >= MAX_RETRY_WAIT_MS) throw pushBack(status, 'unavailable', retryAfter, href);

      if (status < 500 || attempt >= retries) throw new SourceHttpError(status, href);
      const waitMs = Math.min(retryAfter ?? 1000 * 2 ** attempt * (1 + random()), MAX_RETRY_WAIT_MS);
      log.warn({ url: href, status, attempt: attempt + 1, waitMs }, 'source returned a server error; retrying');
      await sleep(waitMs);
    }
  }

  /** GET a path (or absolute URL on the same origin) and resolve with the response body text. */
  function getHtml(pathOrUrl) {
    const url = new URL(pathOrUrl, `${origin}/`);
    if (url.origin !== origin) {
      return Promise.reject(new SourceError(`Refusing to fetch outside ${origin}: ${url.href}`));
    }
    const run = queue.then(() => {
      if (paused()) throw pausedError(url.href);
      return fetchWithRetry(url.href);
    });
    queue = run.catch(() => {});
    return run;
  }

  /** Whether the source has asked us to pause, for the scheduler and the console. */
  function state() {
    const active = paused();
    return { coolingDownUntil: active ? pause.until : null, reason: active ? pause.reason : null, status: active ? pause.status : null, streak };
  }

  /** Carry a pause over a restart (from what the previous process published). */
  function restore({ coolingDownUntil, reason = null, status = null, streak: s = 0 } = {}) {
    if (!Number.isFinite(coolingDownUntil) || coolingDownUntil <= now()) return;
    pause = { until: coolingDownUntil, reason, status };
    streak = Math.max(streak, Number(s) || 0);
  }

  return { getHtml, state, restore };
}

/** Retry-After as milliseconds from now (seconds or an HTTP date), or null. */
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
  return Math.max(ms, 0);
}
