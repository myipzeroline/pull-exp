// Read past channel posts (nothing is written or forwarded) and compare them with the results we store.
//   npm run tg:check -- --days 3
import { parseArgs } from 'node:util';
import { loadConfig, loadDotEnv } from '../config.js';
import { createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { createRepos } from '../db/index.js';
import { connectTelegram, createGramAdapter, telegramProblem } from '../telegram/gram.js';
import { createCardReader } from '../telegram/ocr.js';
import { createTelegramCollector } from '../telegram/collector.js';
import { runCli, UsageError } from './run.js';

const USAGE = 'Usage: npm run tg:check -- --days 3   (1–14 days back; read-only)';
const silent = { info() {}, warn() {}, error() {}, debug() {} };

await runCli(async () => {
  const { values } = parseArgs({ options: { days: { type: 'string', default: '3' } } });
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 14) throw new UsageError('--days must be between 1 and 14');

  loadDotEnv();
  const config = loadConfig();
  const tg = config.telegram;
  const problem = telegramProblem(tg);
  if (problem) throw new UsageError(problem);

  const pool = createPool(config.db);
  const client = await connectTelegram(tg);
  const reader = createCardReader({ cachePath: 'data/tessdata' });
  try {
    await runMigrations(pool);
    const repos = createRepos(pool);
    const adapter = createGramAdapter(client, { channel: tg.channel, group: null });
    await adapter.resolve();
    const collector = createTelegramCollector({ adapter, reader, repos, log: silent, config: { ...tg, fillIn: false } });
    const tally = { confirmed: 0, mismatch: 0, missing: 0, skipped: 0 };
    const mismatches = [];
    const reasons = new Map();
    let n = 0;
    for await (const post of adapter.since(new Date(Date.now() - days * 86_400_000))) {
      const r = await collector.readPost(post).catch((err) => ({ outcome: 'skipped', reason: `ผิดพลาด: ${err.message}` }));
      tally[r.outcome] += 1;
      n += 1;
      if (r.outcome === 'mismatch') mismatches.push(`${r.name} ${r.draw.drawDate}: อ่านได้ ${r.draw.topNumber}/${r.draw.bottomNumber} · ในระบบ ${r.stored.topNumber}/${r.stored.bottomNumber}`);
      if (r.outcome === 'skipped') reasons.set(r.reason.replace(/ \(อ่านได้.*$/, ''), (reasons.get(r.reason.replace(/ \(อ่านได้.*$/, '')) ?? 0) + 1);
      if (n % 25 === 0) console.log(`…อ่านแล้ว ${n} โพสต์`);
    }
    const compared = tally.confirmed + tally.mismatch;
    console.log(`\nอ่าน ${n} โพสต์ย้อนหลัง ${days} วัน`);
    console.log(`  ตรงกับผลในระบบ  ${tally.confirmed}${compared ? `  (${((tally.confirmed / compared) * 100).toFixed(1)}% ของที่เทียบได้)` : ''}`);
    console.log(`  ไม่ตรง           ${tally.mismatch}`);
    console.log(`  ในระบบยังไม่มี    ${tally.missing}  (ถ้าเปิด TG_FILL_IN จะเติมให้)`);
    console.log(`  ข้าม             ${tally.skipped}`);
    for (const m of mismatches.slice(0, 20)) console.log(`    ไม่ตรง: ${m}`);
    for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`    ข้าม ${count}: ${reason}`);
    return 0;
  } finally {
    await reader.close();
    await client.destroy();
    await pool.end();
  }
}, { usage: USAGE });
