import { freshness } from '../../lib/freshness.js';
import { todayBangkok } from '../../lib/time.js';

// Health is public and unthrottled: probe the DB at most this often, outages included.
const PROBE_TTL_MS = 5000;

const healthSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    data: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ok', 'degraded', 'down'] },
        db: { type: 'string', enum: ['up', 'down'] },
        lastPollAgeSec: { type: ['integer', 'null'], description: 'Always null (kept for older clients)' },
        lastResultAgeSec: { type: ['integer', 'null'], description: 'Seconds since the newest result was stored' },
        jobs: { type: 'object', description: 'Always empty (kept for older clients)' },
        version: { type: 'string' },
        uptimeSec: { type: 'integer' },
      },
    },
  },
};

/** GET /v1/health — public. 503 when the DB is unreachable; "degraded" when no new result arrived for a while. */
export default async function healthRoutes(app, { repos, cache, now, version, startedAt }) {
  /** Never throws: a DB outage is a result ({ db: 'down' }) so it is cached like any other. */
  async function probe() {
    try {
      await repos.ping();
      const since = todayBangkok(new Date(now().getTime() - 86_400_000));
      return { db: 'up', lastResultAt: await repos.draws.latestResultAt({ since }) };
    } catch {
      return { db: 'down', lastResultAt: null };
    }
  }

  app.get(
    '/health',
    {
      schema: {
        tags: ['system'],
        summary: 'Service health (no API key needed)',
        description: '`degraded` when no new result arrived in the last 150 min; HTTP 503 when the database is down.',
        security: [],
        response: { 200: healthSchema, 503: healthSchema },
      },
    },
    async (request, reply) => {
      const { db, lastResultAt } = await cache.wrap('health-probe', PROBE_TTL_MS, probe);
      const fresh = freshness({ lastResultAt, now: now() });
      const status = db === 'down' ? 'down' : fresh.status;

      reply.code(db === 'down' ? 503 : 200).header('cache-control', 'no-store');
      return {
        ok: db === 'up',
        data: {
          status,
          db,
          lastPollAgeSec: null,
          lastResultAgeSec: fresh.lastResultAgeSec,
          jobs: {},
          version,
          uptimeSec: Math.round((now().getTime() - startedAt.getTime()) / 1000),
        },
      };
    },
  );
}
