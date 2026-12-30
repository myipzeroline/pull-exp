import { createHash } from 'node:crypto';
import { parseResultIndexPage } from '../source/exphuay-parse.js';

/**
 * One poll of the source `/result` page: today's finished draws for every lottery,
 * plus the full lottery list (written only when it changed since the last poll).
 */
export function createPollLatest({ fetcher, repos, log }) {
  let lastListHash = null;

  return async function pollLatest() {
    const html = await fetcher.getHtml('/result');
    const { lotteries, draws, skipped } = parseResultIndexPage(html);

    let lotteriesSynced = false;
    const listHash = createHash('sha1').update(JSON.stringify(lotteries)).digest('hex');
    // Never "deactivate everything" because of an empty list.
    if (lotteries.length && listHash !== lastListHash) {
      await repos.lotteries.upsertMany(lotteries, { deactivateMissing: true });
      lastListHash = listHash;
      lotteriesSynced = true;
    }

    const counts = await repos.draws.upsertMany(draws);
    if (skipped.length) log.warn({ skipped }, 'skipped invalid source records');
    if (counts.inserted || counts.updated) log.info({ ...counts }, 'stored new lottery results');

    return { draws: draws.length, ...counts, skipped: skipped.length, lotteriesSynced };
  };
}
