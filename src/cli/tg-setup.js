// Join the results channel and create our private group once; print an invite link for the team.
//   npm run tg:setup
import { Api } from 'telegram';
import { loadConfig, loadDotEnv } from '../config.js';
import { GROUP_TITLE, connectTelegram, groupPeer, readState, telegramProblem, writeState } from '../telegram/gram.js';
import { runCli, UsageError } from './run.js';

const USAGE = 'Usage: npm run tg:setup   (after npm run tg:login)';

await runCli(async () => {
  loadDotEnv();
  const { telegram: tg } = loadConfig();
  const problem = telegramProblem(tg);
  if (problem) throw new UsageError(problem);
  const client = await connectTelegram(tg);
  try {
    const source = await client.getEntity(tg.channel);
    await client.invoke(new Api.channels.JoinChannel({ channel: source })).catch((err) => {
      if (!/USER_ALREADY_PARTICIPANT/.test(err.message ?? '')) throw err;
    });
    const state = readState(tg.stateFile);
    let { group } = state;
    if (!group) {
      const res = await client.invoke(new Api.channels.CreateChannel({
        title: GROUP_TITLE, about: 'zeroLotto ส่งต่อรูปผลหวยมาที่นี่ และตอบว่าอ่านได้อะไร', megagroup: true,
      }));
      const created = res.chats[0];
      group = { id: String(created.id), accessHash: String(created.accessHash), title: created.title };
      writeState(tg.stateFile, { ...state, group });
      console.log(`สร้างกลุ่ม "${group.title}" แล้ว`);
    }
    const invite = await client.invoke(new Api.messages.ExportChatInvite({ peer: groupPeer(group) }));
    console.log(`เข้าช่องต้นทางแล้ว · กลุ่ม "${group.title}" พร้อมใช้`);
    console.log(`ลิงก์เชิญทีมเข้ากลุ่ม: ${invite.link}`);
    console.log('ขั้นต่อไป: npm run tg:check -- --days 3   (อ่านย้อนหลังเทียบกับผลที่มี ก่อนเปิด TG_FILL_IN)');
  } finally {
    await client.destroy();
  }
  return 0;
}, { usage: USAGE });
