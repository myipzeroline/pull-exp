// GramJS (Telegram user account, MTProto) behind the small interface the collector needs.
import fs from 'node:fs';
import path from 'node:path';
import bigInt from 'big-integer';
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { NewMessage } from 'telegram/events/index.js';
import { Logger } from 'telegram/extensions/index.js';
import { LogLevel } from 'telegram/extensions/Logger.js';

export const GROUP_TITLE = 'zeroLotto รับผลหวย';

/** Why the Telegram reader cannot run yet, or null. */
export function telegramProblem(tg) {
  if (!tg.apiId || !tg.apiHash) return 'ยังไม่ได้ตั้ง TG_API_ID / TG_API_HASH ใน .env (สร้างที่ https://my.telegram.org ด้วยบัญชีระบบ)';
  if (!tg.channel) return 'ยังไม่ได้ตั้ง TG_SOURCE_CHANNEL ใน .env';
  if (!fs.existsSync(tg.sessionFile)) return 'ยังไม่ได้ล็อกอินบัญชีระบบ (รัน npm run tg:login บน server)';
  return null;
}

export function createTelegramClient(tg, session = '') {
  return new TelegramClient(new StringSession(session), tg.apiId, tg.apiHash, {
    connectionRetries: 10,
    retryDelay: 3000,
    autoReconnect: true,
    floodSleepThreshold: 120,
    baseLogger: new Logger(LogLevel.ERROR),
  });
}

/** The session file grants access to the account: written with owner-only permissions. */
export function saveSession(file, session) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, session, { mode: 0o600 });
}

export function readState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
}

/** A connected, logged-in client (throws with the next step when the session is gone). */
export async function connectTelegram(tg) {
  const client = createTelegramClient(tg, fs.readFileSync(tg.sessionFile, 'utf8').trim());
  await client.connect();
  if (!(await client.checkAuthorization())) {
    await client.destroy();
    throw new Error('session ของ Telegram ใช้ไม่ได้แล้ว รัน npm run tg:login ใหม่');
  }
  return client;
}

export const groupPeer = (group) => new Api.InputPeerChannel({ channelId: bigInt(group.id), accessHash: bigInt(group.accessHash) });

/**
 * @param {TelegramClient} client logged in
 * @param {{ channel: string, group: { id: string, accessHash: string } | null }} where
 */
export function createGramAdapter(client, { channel, group }) {
  let source = null;
  const target = group ? groupPeer(group) : null;
  const toPost = (m) => ({ id: m.id, date: new Date(m.date * 1000), hasPhoto: Boolean(m.photo), raw: m });
  const fromSource = (m) => source && String(m?.peerId?.channelId ?? '') === String(source.id);

  return {
    async resolve() {
      source = await client.getEntity(channel);
    },
    onPost(handler) {
      client.addEventHandler((event) => {
        if (fromSource(event.message)) handler(toPost(event.message));
      }, new NewMessage({}));
    },
    async history({ minId = 0, limit = 500 }) {
      return (await client.getMessages(source, { limit, minId })).map(toPost);
    },
    async latest(limit = 20) {
      return (await client.getMessages(source, { limit })).map(toPost);
    },
    /** These posts (deleted ones are left out). */
    async byIds(ids) {
      return (await client.getMessages(source, { ids })).filter((m) => m?.id && m.className !== 'MessageEmpty').map(toPost);
    },
    /** Posts from `fromDate` until now, newest first. */
    async *since(fromDate) {
      for await (const m of client.iterMessages(source, {})) {
        if (m.date * 1000 < fromDate.getTime()) break;
        yield toPost(m);
      }
    },
    async download(post) {
      return client.downloadMedia(post.raw, {});
    },
    async forward(post) {
      if (!target) return null;
      const sent = await client.forwardMessages(target, { messages: [post.id], fromPeer: source });
      return sent?.[0]?.id ?? null;
    },
    async reply(messageId, text) {
      if (!target || !messageId) return;
      await client.sendMessage(target, { message: text, replyTo: messageId });
    },
    async close() {
      await client.destroy();
    },
  };
}
