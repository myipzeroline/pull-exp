import { DATE_PATTERN, drawSchema, envelope, lotterySchema, slugParams, typeQuery } from '../schemas.js';
import { drawToJson, lotteryToJson, typeName } from '../serializers.js';
import { ApiError, notFound } from '../errors.js';
import { isValidDateString } from '../../lib/time.js';

const LIST_TTL = 300000;
const ITEM_TTL = 15000;
const LOTTERY_ROW_TTL = 60000;
const HISTORY_TTL = 60000;

export default async function lotteryRoutes(app, { repos, cache }) {
  app.get(
    '/types',
    {
      schema: {
        tags: ['lotteries'],
        summary: 'Lottery types with Thai names and active counts',
        response: envelope({
          type: 'array',
          items: { type: 'object', properties: { type: { type: 'string' }, name: { type: 'string' }, count: { type: 'integer' } } },
        }),
      },
    },
    async () => {
      const rows = await cache.wrap('types', LIST_TTL, () => repos.lotteries.countByType());
      return { ok: true, data: rows.map((r) => ({ type: r.type, name: typeName(r.type), count: r.count })) };
    },
  );

  app.get(
    '/lotteries',
    {
      schema: {
        tags: ['lotteries'],
        summary: 'All lotteries',
        querystring: {
          type: 'object',
          properties: { type: typeQuery, active: { type: 'boolean', description: 'true = only active, false = only inactive' } },
        },
        response: envelope({ type: 'array', items: lotterySchema }, { type: 'object', properties: { count: { type: 'integer' } } }),
      },
    },
    async (request) => {
      const { type, active } = request.query;
      const rows = await cache.wrap(`lotteries|${type ?? ''}`, LIST_TTL, () => repos.lotteries.list({ type }));
      const data = rows.filter((l) => active === undefined || l.isActive === active).map(lotteryToJson);
      return { ok: true, data, meta: { count: data.length } };
    },
  );

  app.get(
    '/lotteries/:slug',
    {
      schema: {
        tags: ['lotteries'],
        summary: 'One lottery with its latest result',
        params: slugParams,
        response: envelope({
          type: 'object',
          properties: { ...lotterySchema.properties, latest: { anyOf: [drawSchema, { type: 'null' }] } },
        }),
      },
    },
    async (request) => {
      const { slug } = request.params;
      const data = await cache.wrap(`lottery|${slug}`, ITEM_TTL, async () => {
        const lottery = await repos.lotteries.get(slug);
        if (!lottery) return null;
        const latest = await repos.draws.latestFor(slug);
        return { ...lotteryToJson(lottery), latest: latest ? drawToJson(latest) : null };
      });
      if (!data) throw notFound(`Lottery "${slug}"`);
      return { ok: true, data };
    },
  );

  app.get(
    '/lotteries/:slug/results',
    {
      schema: {
        tags: ['results'],
        summary: 'Result history of one lottery (newest first)',
        params: slugParams,
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, maximum: 100000, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
            from: { type: 'string', pattern: DATE_PATTERN, description: 'YYYY-MM-DD, inclusive' },
            to: { type: 'string', pattern: DATE_PATTERN, description: 'YYYY-MM-DD, inclusive' },
          },
        },
        response: envelope(
          { type: 'array', items: drawSchema },
          {
            type: 'object',
            properties: {
              lottery: lotterySchema,
              page: { type: 'integer' },
              limit: { type: 'integer' },
              total: { type: 'integer' },
              totalPages: { type: 'integer' },
            },
          },
        ),
      },
    },
    async (request) => {
      const { slug } = request.params;
      const { page, limit, from, to } = request.query;
      for (const [name, value] of [['from', from], ['to', to]]) {
        if (value !== undefined && !isValidDateString(value)) throw new ApiError(400, 'INVALID_REQUEST', `${name} must be a real date (YYYY-MM-DD)`);
      }
      if (from && to && from > to) throw new ApiError(400, 'INVALID_REQUEST', 'from must be on or before to');

      const lottery = await cache.wrap(`lotteryRow|${slug}`, LOTTERY_ROW_TTL, () => repos.lotteries.get(slug));
      if (!lottery) throw notFound(`Lottery "${slug}"`);
      const { items, total } = await cache.wrap(`history|${slug}|${page}|${limit}|${from ?? ''}|${to ?? ''}`, HISTORY_TTL, () =>
        repos.draws.history(slug, { page, limit, from, to }),
      );
      return {
        ok: true,
        data: items.map(drawToJson),
        meta: { lottery: lotteryToJson(lottery), page, limit, total, totalPages: Math.ceil(total / limit) },
      };
    },
  );
}
