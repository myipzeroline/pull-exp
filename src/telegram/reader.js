// Start/stop the Telegram collector with the worker lease: connect, retry while it cannot, and report its state.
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
    let c = null;
    try {
      const client = await d.connectTelegram(config);
      const group = d.readState(config.stateFile).group ?? null;
      if (!group) log.warn('no group yet (run npm run tg:setup): posts are read but not forwarded');
      ocr = d.createCardReader({ cachePath: 'data/tessdata' });
      c = d.createTelegramCollector({ adapter: d.createGramAdapter(client, { channels: config.channels, channel: config.channel, group }), reader: ocr, repos, log, config });
      if (!wanted) {
        await c.stop().catch(() => {}); // stopped while connecting: close the client again
        return;
      }
      collector = c; // its state counts from now: reading the backlog can take minutes
      await c.start();
      if (!wanted) return; // stop() has closed it meanwhile
      lastError = null;
      log.info({ fillIn: config.fillIn }, 'telegram reader started');
    } catch (err) {
      if (!wanted) return; // a requested stop closes the client, which ends a start in progress
      lastError = err.message;
      log.error({ err: err.message }, 'telegram reader could not start; retrying in 10 min');
      if (collector === c) collector = null;
      await c?.stop().catch(() => {}); // never leave its Telegram client connected before the retry
      await ocr?.close().catch(() => {});
      ocr = null;
      retry = timers.setTimeout(connect, RETRY_MS);
    }
  }

  async function stop() {
    wanted = false;
    if (retry) timers.clearTimeout(retry);
    retry = null;
    const c = collector;
    collector = null;
    // at once, not after the start: a backlog read ends after its current post, then the client closes
    const closing = c?.stop().catch((err) => log.warn({ err: err.message }, 'telegram reader did not stop cleanly'));
    await starting;
    await closing;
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
