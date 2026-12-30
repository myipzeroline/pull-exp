// Live check that the source site still parses (no database needed).
//   npm run smoke
// Exit code 1 means the source changed shape or is unreachable: fix before trusting new data.
import { loadDotEnv } from '../config.js';
import { createFetcher } from '../source/fetcher.js';
import { parseBackwardPage, parseResultIndexPage } from '../source/exphuay-parse.js';

loadDotEnv();
const fetcher = createFetcher({
  baseUrl: process.env.SOURCE_BASE_URL || 'https://exphuay.com',
  userAgent: process.env.SCRAPER_USER_AGENT || 'lt-api-bot/1.0',
  minDelayMs: 1500,
  timeoutMs: 15000,
  retries: 2,
});

let failed = false;
try {
  const index = parseResultIndexPage(await fetcher.getHtml('/result'));
  const byType = {};
  for (const l of index.lotteries) byType[l.type] = (byType[l.type] ?? 0) + 1;
  console.log(`/result            lotteries=${index.lotteries.length} ${JSON.stringify(byType)}`);
  console.log(`                   today's draws=${index.draws.length} skipped=${index.skipped.length}`);
  if (index.lotteries.length < 50) {
    failed = true;
    console.error('  ✗ suspiciously few lotteries');
  }
  for (const s of index.skipped.slice(0, 10)) console.log(`  skipped ${s.slug}: ${s.reason}`);

  const backward = parseBackwardPage(await fetcher.getHtml('/backward/goverment?page=1'));
  const newest = backward.draws[0];
  console.log(`/backward/goverment total=${backward.total} draws=${backward.draws.length} newest=${newest?.drawDate} ${newest?.topNumber}/${newest?.bottomNumber}`);
  if (!backward.draws.length) {
    failed = true;
    console.error('  ✗ no history parsed');
  }
} catch (err) {
  failed = true;
  console.error(`✗ ${err.name}: ${err.message}`);
}
console.log(failed ? '\nSMOKE FAILED' : '\nSMOKE OK');
process.exitCode = failed ? 1 : 0;
