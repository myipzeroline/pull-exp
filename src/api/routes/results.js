import { DATE_PATTERN, envelope, resultSchema, typeQuery } from '../schemas.js';
import { resultToJson } from '../serializers.js';
import { ApiError } from '../errors.js';
import { isValidDateString, todayBangkok } from '../../lib/time.js';

const RESULTS_TTL = 15000;

export default async function resultRoutes(app, { repos, cache, now }) {
  app.get(
    '/results/latest',
    {
      schema: {
        tags: ['results'],
        summary: 'Latest result of every lottery',
        description: 'One entry per lottery: its most recent draw. This is what a "ผลหวยล่าสุด" page needs.',
        querystring: { type: 'object', properties: { type: typeQuery } },
        response: envelope(
          { type: 'array', items: resultSchema },
          { type: 'object', properties: { count: { type: 'integer' }, generatedAt: { type: 'string', format: 'date-time' } } },
        ),
      },
    },
    async (request) => {
      const { type } = request.query;
      const payload = await cache.wrap(`latest|${type ?? ''}`, RESULTS_TTL, async () => {
        const rows = await repos.draws.latestPerLottery({ type });
        return { data: rows.map(resultToJson), generatedAt: now().toISOString() };
      });
      return { ok: true, data: payload.data, meta: { count: payload.data.length, generatedAt: payload.generatedAt } };
    },
  );

  app.get(
    '/results',
    {
      schema: {
        tags: ['results'],
        summary: 'All results drawn on one date',
        querystring: {
          type: 'object',
          properties: {
            date: { type: 'string', pattern: DATE_PATTERN, description: 'YYYY-MM-DD (Asia/Bangkok). Default: today' },
            type: typeQuery,
          },
        },
        response: envelope(
          { type: 'array', items: resultSchema },
          { type: 'object', properties: { date: { type: 'string', format: 'date' }, count: { type: 'integer' } } },
        ),
      },
    },
    async (request) => {
      const { type } = request.query;
      const date = request.query.date ?? todayBangkok(now());
      if (!isValidDateString(date)) throw new ApiError(400, 'INVALID_REQUEST', 'date must be a real date (YYYY-MM-DD)');
      const rows = await cache.wrap(`date|${date}|${type ?? ''}`, RESULTS_TTL, () => repos.draws.byDate(date, { type }));
      return { ok: true, data: rows.map(resultToJson), meta: { date, count: rows.length } };
    },
  );
}
