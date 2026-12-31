// Start/stop the Telegram collector with the scraper lease: connect, retry while it cannot, and report its state.
import * as gram from './gram.js';
import { createCardReader } from './ocr.js';
import { createTelegramCollector } from './collector.js';

const DEFAULTS = {
  telegramProblem: gram.telegramProblem, connectTelegram: gram.connectTelegram, createGramAdapter: gram.createGramAdapter,
  readState: gram.readState, createCardReader, createTelegramCollector,
};

const RETRY_MS = 10 * 60_000;

export function createTelegramReader({ config, repos, log, timers = globalThis, deps = {} }) {
  const d = { ...DEFAULTS, ...deps };
  const problem = d.telegramProblem(config);
  let collector = null;
  let ocr = null;
  let wanted = false;
  let retry = null;
  let lastError = null;
  let starting = null;
  if (problem) log.info({ problem }, 'telegram reader is off');

  async function connect() {
    retry = null;
    if (!wanted || collector) return;
    try {
      const client = await d.connectTelegram(config);
      const group = d.readState(config.stateFile).group ?? null;
      if (!group) log.warn('no group yet (run npm run tg:setup): posts are read but not forwarded');
      ocr = d.createCardReader({ cachePath: 'data/tessdata' });
      const c = d.createTelegramCollector({ adapter: d.createGramAdapter(client, { channel: config.channel, group }), reader: ocr, repos, log, config });
      await c.start();
      collector = c;
      lastError = null;
      log.info({ fillIn: config.fillIn }, 'telegram reader started');
      if (!wanted) await stop();
    } catch (err) {
      lastError = err.message;
      log.error({ err: err.message }, 'telegram reader could not start; retrying in 10 min');
      await ocr?.close().catch(() => {});
      ocr = null;
      if (wanted) retry = timers.setTimeout(connect, RETRY_MS);
    }
  }

  async function stop() {
    wanted = false;
    if (retry) timers.clearTimeout(retry);
    retry = null;
    await starting;
    const c = collector;
    collector = null;
    await c?.stop().catch((err) => log.warn({ err: err.message }, 'telegram reader did not stop cleanly'));
    await ocr?.close().catch(() => {});
    ocr = null;
  }

  return {
    start() {
      if (problem || wanted) return undefined;
      wanted = true;
      starting = connect();
      return starting;
    },
    stop,
    state() {
      if (problem) return { configured: false, connected: false, problem };
      return { configured: true, ...(collector ? collector.state() : { connected: false, fillIn: Boolean(config.fillIn) }), lastError: collector?.state().lastError ?? lastError };
    },
  };
}
