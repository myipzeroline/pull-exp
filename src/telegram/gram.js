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

/** Join a public channel or group (already a member is fine). */
export async function joinChannel(client, entity) {
  await client.invoke(new Api.channels.JoinChannel({ channel: entity })).catch((err) => {
    if (!/USER_ALREADY_PARTICIPANT/.test(err.message ?? '')) throw err;
  });
}

/**
 * @param {TelegramClient} client logged in
 * @param {{ channels: string[], group: { id: string, accessHash: string } | null }} where the channels to read (in order)
 */
export function createGramAdapter(client, { channels, channel = null, group }) {
  const names = channels?.length ? channels : [channel];
  const sources = new Map(); // name → { entity, admins: Set<string> | null }
  const problems = {}; // name → why it could not be opened
  const target = group ? groupPeer(group) : null;
  const sourceName = (m) => {
    const id = String(m?.peerId?.channelId ?? '');
    for (const [name, s] of sources) if (String(s.entity.id) === id) return name;
    return null;
  };
  const toPost = (m, name) => {
    const admins = sources.get(name)?.admins;
    const user = m.fromId?.className === 'PeerUser' ? String(m.fromId.userId) : null;
    return {
      id: m.id, date: new Date(m.date * 1000), hasPhoto: Boolean(m.photo), caption: m.message ?? '', channel: name,
      // in a group anyone may post: only the group itself (anonymous admins) and its admins count
      fromMember: Boolean(admins && user && !admins.has(user)),
      raw: m,
    };
  };
  const entity = (name) => sources.get(name).entity;

  return {
    /** Find each channel, join it, and for a group learn who its admins are. One that fails is left out (see problems). */
    async resolve() {
      for (const name of names) {
        try {
          const e = await client.getEntity(name);
          await joinChannel(client, e);
          let admins = null;
          if (e.megagroup) {
            const list = await client.getParticipants(e, { filter: new Api.ChannelParticipantsAdmins() });
            admins = new Set(list.map((u) => String(u.id)));
          }
          sources.set(name, { entity: e, admins });
          delete problems[name];
        } catch (err) {
          problems[name] = err.message;
        }
      }
      if (!sources.size) throw new Error(problems[names[0]] ?? 'เปิดช่องไม่ได้');
    },
    /** The channels that could be opened, in order. */
    available: () => names.filter((n) => sources.has(n)),
    problems,
    onPost(handler) {
      client.addEventHandler((event) => {
        const name = sourceName(event.message);
        if (name) handler(toPost(event.message, name));
      }, new NewMessage({}));
    },
    async history(name, { minId = 0, limit = 500 }) {
      return (await client.getMessages(entity(name), { limit, minId })).map((m) => toPost(m, name));
    },
    async latest(name, limit = 20) {
      return (await client.getMessages(entity(name), { limit })).map((m) => toPost(m, name));
    },
    /** These posts (deleted ones are left out). */
    async byIds(name, ids) {
      return (await client.getMessages(entity(name), { ids })).filter((m) => m?.id && m.className !== 'MessageEmpty').map((m) => toPost(m, name));
    },
    /** Posts from `fromDate` until now, newest first. */
    async *since(name, fromDate) {
      for await (const m of client.iterMessages(entity(name), {})) {
        if (m.date * 1000 < fromDate.getTime()) break;
        yield toPost(m, name);
      }
    },
    async download(post) {
      return client.downloadMedia(post.raw, {});
    },
    async forward(post) {
      if (!target) return null;
      const sent = await client.forwardMessages(target, { messages: [post.id], fromPeer: entity(post.channel) });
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
