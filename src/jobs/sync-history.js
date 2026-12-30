import { parseBackwardPage, BACKWARD_PAGE_SIZE } from '../source/exphuay-parse.js';

/**
 * Walk `/backward/{slug}?page=N` for each lottery.
 * - Never fully synced: walk every page, then mark the lottery synced.
 * - Already synced: stop at the first page that changes nothing (cheap catch-up).
 * One lottery failing never stops the others.
 */
export function createSyncHistory({ fetcher, repos, log }) {
  return async function syncHistory({ slugs, maxPages = Infinity, signal, onProgress } = {}) {
    const all = await repos.lotteries.listForHistory();
    const targets = slugs ? all.filter((l) => slugs.includes(l.slug)) : all;
    const stats = { lotteries: 0, pages: 0, inserted: 0, updated: 0, errors: [] };

    for (const { slug, historySyncedAt } of targets) {
      if (signal?.aborted) break;
      stats.lotteries += 1;
      let error = null;
      try {
        for (let page = 1; page <= maxPages; page += 1) {
          if (signal?.aborted) break;
          const parsed = parseBackwardPage(await fetcher.getHtml(`/backward/${encodeURIComponent(slug)}?page=${page}`));
          stats.pages += 1;
          const counts = parsed.draws.length
            ? await repos.draws.upsertMany(parsed.draws)
            : { inserted: 0, updated: 0, unchanged: 0 };
          stats.inserted += counts.inserted;
          stats.updated += counts.updated;

          if (page >= Math.ceil(parsed.total / BACKWARD_PAGE_SIZE)) {
            await repos.lotteries.markHistorySynced(slug);
            break;
          }
          if (historySyncedAt && counts.inserted + counts.updated === 0) break;
        }
      } catch (err) {
        error = err.message;
        stats.errors.push({ slug, message: err.message });
        log.warn({ slug, err: err.message }, 'history sync failed for lottery');
      }
      onProgress?.({ slug, done: stats.lotteries, total: targets.length, pages: stats.pages, inserted: stats.inserted, error });
    }
    if (stats.inserted || stats.updated || stats.errors.length) log.info({ ...stats, errors: stats.errors.length }, 'history sync finished');
    return stats;
  };
}
