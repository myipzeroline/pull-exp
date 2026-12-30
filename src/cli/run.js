import { ConfigError } from '../config.js';

/** Wrong command-line usage: printed together with the usage text. */
export class UsageError extends Error {}

/**
 * Run a CLI's async `main` so that typos and configuration problems print a short
 * message (plus usage) instead of a stack trace. `main` may return an exit code.
 */
export async function runCli(main, { usage }) {
  try {
    process.exitCode = (await main()) ?? 0;
  } catch (err) {
    if (err instanceof UsageError || String(err?.code).startsWith('ERR_PARSE_ARGS')) {
      // Node's parseArgs adds advice about positional "--" arguments that only confuses here.
      const message = String(err.message).replace(/\. To specify a positional argument[\s\S]*$/, '');
      console.error(`Error: ${message}\n\n${usage}`);
    } else if (err instanceof ConfigError) {
      console.error(`${err.message}\n\nSet these in .env (see .env.example).`);
    } else {
      console.error(`Error: ${err?.message ?? err}`);
    }
    process.exitCode = 1;
  }
}
