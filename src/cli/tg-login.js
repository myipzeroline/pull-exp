// One-time interactive login of the system Telegram account (run it on the server that will read the channel).
//   npm run tg:login
import readline from 'node:readline/promises';
import { loadConfig, loadDotEnv } from '../config.js';
import { createTelegramClient, saveSession } from '../telegram/gram.js';
import { runCli, UsageError } from './run.js';

const USAGE = 'Usage: npm run tg:login   (needs TG_API_ID / TG_API_HASH in .env; asks for the phone number and the code Telegram sends)';

await runCli(async () => {
  loadDotEnv();
  const { telegram: tg } = loadConfig();
  if (!tg.apiId || !tg.apiHash) {
    throw new UsageError('ใส่ TG_API_ID และ TG_API_HASH ใน .env ก่อน (สร้างที่ https://my.telegram.org > API development tools ด้วยบัญชีระบบ)');
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q) => (await rl.question(q)).trim();
  const client = createTelegramClient(tg, '');
  try {
    await client.start({
      phoneNumber: () => ask('เบอร์โทรของบัญชี Telegram ระบบ (เช่น +66xxxxxxxxx): '),
      phoneCode: () => ask('รหัสที่ Telegram ส่งมา: '),
      password: () => ask('รหัสผ่าน 2 ขั้นตอนของ Telegram (ถ้าไม่ได้ตั้งไว้ กด Enter): '),
      onError: (err) => console.error('ผิดพลาด:', err.message),
    });
    saveSession(tg.sessionFile, String(client.session.save()));
    const me = await client.getMe();
    console.log(`\nเข้าสู่ระบบแล้ว: ${me.firstName ?? ''} (@${me.username ?? '-'})`);
    console.log(`บันทึก session ไว้ที่ ${tg.sessionFile} — ไฟล์นี้เท่ากับสิทธิ์เข้าบัญชี ห้ามแชร์และห้าม commit`);
    console.log('ขั้นต่อไป: npm run tg:setup');
  } finally {
    rl.close();
    await client.destroy();
  }
  return 0;
}, { usage: USAGE });
