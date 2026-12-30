import { createHash } from 'node:crypto';
import { parseResultIndexPage } from '../source/exphuay-parse.js';
import { recordCorrections } from './corrections.js';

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
    await recordCorrections({ repos, log }, counts);
    if (skipped.length) log.warn({ skipped }, 'skipped invalid source records');
    if (counts.inserted || counts.updated) log.info({ inserted: counts.inserted, updated: counts.updated }, 'stored new lottery results');

    return {
      draws: draws.length, inserted: counts.inserted, updated: counts.updated, unchanged: counts.unchanged,
      corrected: counts.corrections?.length ?? 0, conflicts: counts.conflicts ?? 0, skipped: skipped.length, lotteriesSynced,
    };
  };
}
