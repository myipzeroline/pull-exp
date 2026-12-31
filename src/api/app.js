import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import compress from '@fastify/compress';
import etag from '@fastify/etag';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { TtlCache } from '../lib/ttl-cache.js';
import { registerAuth } from './auth.js';
import { ApiError, errorBody } from './errors.js';
import healthRoutes from './routes/health.js';
import lotteryRoutes from './routes/lotteries.js';
import resultRoutes from './routes/results.js';
import { registerConsoleApi } from '../console/api.js';
import { registerConsoleStatic } from '../console/static.js';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

const STATUS_CODES = { 400: 'INVALID_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 405: 'METHOD_NOT_ALLOWED', 406: 'NOT_ACCEPTABLE', 413: 'PAYLOAD_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE' };

/** Strip API keys from URLs before they reach the logs. */
export const redactUrl = (url) => String(url).replace(/([?&]api_key=)[^&#]*/gi, '$1[REDACTED]');

const isV1 = (url) => url.split('?')[0].startsWith('/v1/');

/**
 * Build the Fastify app (not listening). `repos` is the data layer from src/db (or a test double);
 * `now` is injectable for tests. Pass `logger: false` to silence logs or pino options to customise them.
 */
export async function buildApp({ config, repos, logger = true, now = () => new Date(), auth = null }) {
  const app = Fastify({
    logger: logger
      ? {
          level: config.logLevel,
          ...(typeof logger === 'object' ? logger : {}),
          serializers: {
            req: (req) => ({ method: req.method, url: redactUrl(req.url), remoteAddress: req.ip }),
          },
        }
      : false,
    trustProxy: config.trustProxy,
  });

  const cache = new TtlCache({ ttlMs: 15000, max: 2000, now: () => now().getTime() });

  // --- error envelope -------------------------------------------------------
  app.setErrorHandler((err, request, reply) => {
    if (err.validation) return reply.code(400).send(errorBody('INVALID_REQUEST', err.message));
    if (err instanceof ApiError) return reply.code(err.statusCode).send(errorBody(err.code, err.message));
    if (err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send(errorBody(STATUS_CODES[err.statusCode] ?? 'BAD_REQUEST', err.message));
    }
    request.log.error({ err }, 'unhandled error');
    return reply.code(500).send(errorBody('INTERNAL_ERROR', 'Internal server error'));
  });
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(errorBody('NOT_FOUND', `Route ${request.method} ${request.url.split('?')[0]} not found`)),
  );

  // --- transport plugins (order matters: CORS headers are set before auth can reject) ---
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(cors, {
    origin: config.api.corsOrigins === '*' ? true : config.api.corsOrigins,
    methods: ['GET', 'HEAD', 'OPTIONS'],
    allowedHeaders: ['x-api-key', 'content-type', 'if-none-match'],
    exposedHeaders: ['etag', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after'],
    maxAge: 86400,
  });
  await app.register(etag);
  await app.register(compress, { global: true, threshold: 1024 });

  registerAuth(app, { config, repos, now });

  await app.register(rateLimit, {
    global: true,
    hook: 'preHandler', // after auth, so limits can be per API key
    timeWindow: 60000,
    max: (request) => request.apiKey?.rateLimitPerMin ?? config.api.rateLimitPerMin,
    keyGenerator: (request) => (request.apiKey ? `key:${request.apiKey.id}` : `ip:${request.ip}`),
    allowList: (request) => !isV1(request.url) || request.url.split('?')[0] === '/v1/health',
    errorResponseBuilder: (request, context) =>
      new ApiError(429, 'RATE_LIMITED', `Rate limit exceeded (${context.max} requests per minute). Retry in ${context.after}.`),
  });

  const cacheControl = config.api.requireApiKey ? 'private, max-age=15' : 'public, max-age=15, stale-while-revalidate=30';
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'GET' && reply.statusCode === 200 && isV1(request.url) && !reply.hasHeader('cache-control')) {
      reply.header('cache-control', cacheControl);
    }
    return payload;
  });

  // --- docs -----------------------------------------------------------------
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'zeroLotto',
        version,
        description:
          'ผลหวยทุกประเภท (รัฐบาล, หุ้น, ลาว, ฮานอย และอื่นๆ) ผลใหม่เข้าระบบภายใน 1–2 นาทีหลังหวยแต่ละตัวออกผล\n\n' +
          'Send your key in the `x-api-key` header (or `?api_key=`). Every response is `{ ok, data, meta? }` or `{ ok: false, error: { code, message } }`.',
      },
      ...(config.publicUrl ? { servers: [{ url: config.publicUrl }] } : {}),
      tags: [
        { name: 'results', description: 'Lottery results' },
        { name: 'lotteries', description: 'Lottery catalogue' },
        { name: 'system', description: 'Health' },
      ],
      components: {
        securitySchemes: {
          ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'x-api-key' },
          ApiKeyQuery: { type: 'apiKey', in: 'query', name: 'api_key' },
        },
      },
      security: config.api.requireApiKey ? [{ ApiKeyHeader: [] }, { ApiKeyQuery: [] }] : [],
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs', theme: { title: 'เอกสาร API · zeroLotto' } });

  // --- routes ---------------------------------------------------------------
  const startedAt = now();
  const routeOptions = { prefix: '/v1', config, repos, cache, now, version, startedAt };
  await app.register(healthRoutes, routeOptions);
  await app.register(lotteryRoutes, routeOptions);
  await app.register(resultRoutes, routeOptions);

  // admin console (only with CONSOLE_SECRET set and an auth service)
  if (config.console?.enabled && auth) {
    registerConsoleApi(app, { config, repos, auth, now });
    registerConsoleStatic(app);
  }

  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());
  app.get('/', { schema: { hide: true } }, async () => ({
    ok: true,
    data: { name: 'zeroLotto', version, docs: '/docs', openapi: '/openapi.json', health: '/v1/health' },
  }));

  return app;
}
