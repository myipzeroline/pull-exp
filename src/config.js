import { existsSync } from 'node:fs';

export class ConfigError extends Error {
  constructor(problems) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const ROLES = ['all', 'api', 'worker'];
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];
const TRUE = new Set(['true', '1', 'yes', 'on']);
const FALSE = new Set(['false', '0', 'no', 'off']);

/** Load `.env` into process.env if present (existing env vars win). */
export function loadDotEnv(path = '.env') {
  if (existsSync(path)) process.loadEnvFile(path);
}

/**
 * Build the frozen runtime config from environment variables.
 * Collects every problem and throws a single ConfigError listing all of them.
 */
export function loadConfig(env = process.env) {
  const problems = [];
  const raw = (name) => (env[name] === undefined || env[name] === '' ? undefined : String(env[name]));
  const str = (name, fallback) => raw(name)?.trim() ?? fallback;
  const required = (name, { trim = true } = {}) => {
    const value = trim ? str(name) : raw(name);
    if (value === undefined || value === '') problems.push(`${name} is required`);
    return value;
  };
  const int = (name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
    const value = str(name);
    if (value === undefined) return fallback;
    const n = Number(value);
    if (!Number.isInteger(n)) {
      problems.push(`${name} must be an integer (got "${value}")`);
      return fallback;
    }
    if (n < min || n > max) problems.push(`${name} must be between ${min} and ${max} (got ${n})`);
    return n;
  };
  const bool = (name, fallback) => {
    const value = str(name)?.toLowerCase();
    if (value === undefined) return fallback;
    if (TRUE.has(value)) return true;
    if (FALSE.has(value)) return false;
    problems.push(`${name} must be true or false (got "${value}")`);
    return fallback;
  };
  const oneOf = (name, allowed, fallback) => {
    const value = str(name, fallback);
    if (!allowed.includes(value)) problems.push(`${name} must be one of ${allowed.join('|')} (got "${value}")`);
    return value;
  };
  const url = (name, fallback) => {
    const value = str(name, fallback);
    try {
      const u = new URL(value);
      if (!/^https?:$/.test(u.protocol)) throw new Error('protocol');
      return u.origin;
    } catch {
      problems.push(`${name} must be an http(s) URL (got "${value}")`);
      return fallback;
    }
  };

  // the address websites and the team use (e.g. behind a reverse proxy); unset = this machine
  const publicUrl = str('PUBLIC_URL') === undefined ? null : url('PUBLIC_URL');

  const consoleSecret = raw('CONSOLE_SECRET')?.trim();
  if (consoleSecret !== undefined && Buffer.from(consoleSecret, 'base64').length !== 32) {
    problems.push('CONSOLE_SECRET must be 32 random bytes in base64 (generate: node -e "console.log(crypto.randomBytes(32).toString(\'base64\'))")');
  }

  const names = (name) => (str(name) ?? '').split(',').map((s) => s.trim().replace(/^@/, '')).filter(Boolean);
  const channels = names('TG_SOURCE_CHANNEL');

  const corsRaw = str('CORS_ORIGINS', '*');
  const corsOrigins = corsRaw === '*' ? '*' : corsRaw.split(',').map((s) => s.trim()).filter(Boolean);

  const config = {
    publicUrl,
    env: str('NODE_ENV', 'development'),
    host: str('HOST', '0.0.0.0'),
    port: int('PORT', 5111, { min: 1, max: 65535 }),
    role: oneOf('ROLE', ROLES, 'all'),
    trustProxy: bool('TRUST_PROXY', false),
    logLevel: oneOf('LOG_LEVEL', LOG_LEVELS, 'info'),
    db: {
      host: required('DB_HOST'),
      port: int('DB_PORT', 3306, { min: 1, max: 65535 }),
      database: required('DB_NAME'),
      user: required('DB_USER'),
      password: required('DB_PASSWORD', { trim: false }),
      poolSize: int('DB_POOL_SIZE', 10, { min: 1, max: 100 }),
    },
    api: {
      requireApiKey: bool('REQUIRE_API_KEY', true),
      rateLimitPerMin: int('RATE_LIMIT_PER_MIN', 120, { min: 1, max: 100000 }),
      corsOrigins,
    },
    console: {
      enabled: consoleSecret !== undefined,
      secret: consoleSecret ?? null,
      sessionIdleMin: int('SESSION_IDLE_MIN', 60, { min: 5, max: 1440 }),
      sessionMaxHours: int('SESSION_MAX_HOURS', 12, { min: 1, max: 168 }),
      cookieSecure: bool('COOKIE_SECURE', str('NODE_ENV', 'development') === 'production'),
      // admins must turn on 2FA before they can use the console
      requireAdmin2fa: bool('REQUIRE_ADMIN_2FA', true),
    },
    // a Telegram user account reads the results channel (forwarded into our own group); off until set up
    telegram: {
      apiId: int('TG_API_ID', 0, { min: 0, max: 2147483647 }),
      apiHash: str('TG_API_HASH') ?? null,
      sessionFile: str('TG_SESSION_FILE', 'data/telegram.session'),
      stateFile: str('TG_STATE_FILE', 'data/telegram.json'),
      // no default on purpose: which channels are read stays in .env, not in the code ("a,b": channel 1, channel 2)
      channel: channels[0] ?? null,
      channels,
      // channels that are only read and compared (never written): a new channel until its readings look right
      compareOnly: names('TG_COMPARE_ONLY'),
      pollIntervalSec: int('TG_POLL_INTERVAL_SEC', 120, { min: 30, max: 3600 }),
      // store the results read from the images (false = read and report only, e.g. while checking a new setup)
      fillIn: bool('TG_FILL_IN', true),
      // how far back each start reads (posts no run has seen; skipped or short readings again), e.g. 48 once to fill two days
      catchUpHours: int('TG_CATCH_UP_HOURS', 24, { min: 1, max: 168 }),
    },
  };

  if (problems.length) throw new ConfigError(problems);
  return deepFreeze(config);
}

function deepFreeze(obj) {
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') deepFreeze(value);
  }
  return Object.freeze(obj);
}

/** Where people reach this server: PUBLIC_URL, else this machine. */
export const publicBase = (config) => config.publicUrl ?? `http://localhost:${config.port}`;
