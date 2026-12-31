// Read past channel posts (nothing is written or forwarded) and compare them with the results we store.
//   npm run tg:check -- --days 3 [--channel 2]   (stop the server first: it uses the same Telegram session)
import { parseArgs } from 'node:util';
import { loadConfig, loadDotEnv } from '../config.js';
import { createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { createRepos } from '../db/index.js';
import { connectTelegram, createGramAdapter, telegramProblem } from '../telegram/gram.js';
import { createCardReader } from '../telegram/ocr.js';
import { createTelegramCollector } from '../telegram/collector.js';
import { runCli, UsageError } from './run.js';

const USAGE = 'Usage: npm run tg:check -- --days 3 [--channel 2]   (1–14 days back; one channel by its number, or all; read-only)';
const silent = { info() {}, warn() {}, error() {}, debug() {} };

await runCli(async () => {
  const { values } = parseArgs({ options: { days: { type: 'string', default: '3' }, channel: { type: 'string' } } });
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 14) throw new UsageError('--days must be between 1 and 14');
  const only = values.channel === undefined ? null : Number(values.channel);
  if (only !== null && (!Number.isInteger(only) || only < 1)) throw new UsageError('--channel must be a channel number (1 = the first in TG_SOURCE_CHANNEL)');

  loadDotEnv();
  const config = loadConfig();
  const tg = config.telegram;
  const problem = telegramProblem(tg);
  if (problem) throw new UsageError(problem);
  const names = tg.channels.length ? tg.channels : [tg.channel];
  if (only !== null && only > names.length) throw new UsageError(`--channel ${only}: TG_SOURCE_CHANNEL has ${names.length} channel(s)`);

  const pool = createPool(config.db);
  const client = await connectTelegram(tg);
  const reader = createCardReader({ cachePath: 'data/tessdata' });
  try {
    await runMigrations(pool);
    const repos = createRepos(pool);
    const adapter = createGramAdapter(client, { channels: tg.channels, channel: tg.channel, group: null });
    await adapter.resolve();
    const collector = createTelegramCollector({ adapter, reader, repos, log: silent, config: { ...tg, fillIn: false } });
    const from = new Date(Date.now() - days * 86_400_000);
    for (const [i, name] of names.entries()) {
      if (only !== null && i + 1 !== only) continue;
      if (!adapter.available().includes(name)) {
        console.log(`\nช่อง ${i + 1} (@${name}): เปิดช่องไม่ได้ — ${adapter.problems[name]}`);
        continue;
      }
      const tally = { confirmed: 0, longer: 0, mismatch: 0, missing: 0, pending: 0, skipped: 0 };
      const mismatches = [];
      const reasons = new Map();
      let n = 0;
      for await (const post of adapter.since(name, from)) {
        if (post.fromMember) continue; // in a group only the group itself and its admins count
        const r = await collector.readPost(post).catch((err) => ({ outcome: 'skipped', reason: `ผิดพลาด: ${err.message}` }));
        tally[r.outcome] += 1;
        n += 1;
        if (r.outcome === 'mismatch') mismatches.push(`${r.name} ${r.draw.drawDate}: อ่านได้ ${r.draw.topNumber}/${r.draw.bottomNumber} · ในระบบ ${r.stored.topNumber}/${r.stored.bottomNumber}`);
        const why = r.outcome === 'skipped' ? r.reason.replace(/ \(อ่านได้.*$/, '') : null;
        if (why) reasons.set(why, (reasons.get(why) ?? 0) + 1);
        if (n % 25 === 0) console.log(`…ช่อง ${i + 1}: อ่านแล้ว ${n} โพสต์`);
      }
      const compared = tally.confirmed + tally.longer + tally.mismatch;
      const agreed = tally.confirmed + tally.longer;
      console.log(`\nช่อง ${i + 1} (@${name}): อ่าน ${n} โพสต์ย้อนหลัง ${days} วัน${tg.compareOnly.includes(name) ? ' (อ่านเทียบอย่างเดียว)' : ''}`);
      console.log(`  ตรงกับผลในระบบ  ${agreed}${compared ? `  (${((agreed / compared) * 100).toFixed(1)}% ของที่เทียบได้)` : ''}`);
      console.log(`    มีเลขเต็มกว่าที่เก็บ ${tally.longer}  (จะเติมเลขเต็มให้)`);
      console.log(`  ไม่ตรง           ${tally.mismatch}`);
      console.log(`  ในระบบยังไม่มี    ${tally.missing}`);
      console.log(`  การ์ดรอผล        ${tally.pending}`);
      console.log(`  ข้าม             ${tally.skipped}`);
      for (const m of mismatches.slice(0, 20)) console.log(`    ไม่ตรง: ${m}`);
      for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`    ข้าม ${count}: ${reason}`);
    }
    return 0;
  } finally {
    await reader.close();
    await client.destroy();
    await pool.end();
  }
}, { usage: USAGE });
