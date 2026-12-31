import { compactStats } from '../../jobs/stats.js';
import { freshness } from '../../lib/freshness.js';
import { todayBangkok } from '../../lib/time.js';

// Health is public and unthrottled: probe the DB at most this often, outages included.
const PROBE_TTL_MS = 5000;

// Error *messages* are deliberately not exposed here (they can carry internal hosts/ports); see job_status / logs.
const jobSchema = {
  type: 'object',
  properties: {
    lastSuccessAt: { type: ['string', 'null'], format: 'date-time' },
    lastErrorAt: { type: ['string', 'null'], format: 'date-time' },
    lastStats: { type: ['object', 'null'], additionalProperties: true },
  },
};

const healthSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    data: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ok', 'degraded', 'down'] },
        db: { type: 'string', enum: ['up', 'down'] },
        lastPollAgeSec: { type: ['integer', 'null'] },
        lastResultAgeSec: { type: ['integer', 'null'], description: 'Seconds since the newest result was stored (any source)' },
        jobs: { type: 'object', additionalProperties: jobSchema },
        version: { type: 'string' },
        uptimeSec: { type: 'integer' },
      },
    },
  },
};

/** GET /v1/health — public. 503 when the DB is unreachable; "degraded" when polling is stale. */
export default async function healthRoutes(app, { config, repos, cache, now, version, startedAt }) {
  /** Never throws: a DB outage is a result ({ db: 'down' }) so it is cached like any other. */
  async function probe() {
    try {
      await repos.ping();
      const jobs = {};
      for (const j of await repos.jobStatus.all()) {
        jobs[j.job] = { lastSuccessAt: j.lastSuccessAt, lastErrorAt: j.lastErrorAt, lastStats: compactStats(j.lastStats) };
      }
      const since = todayBangkok(new Date(now().getTime() - 86_400_000));
      return { db: 'up', jobs, lastResultAt: await repos.draws.latestResultAt({ since }) };
    } catch {
      return { db: 'down', jobs: {}, lastResultAt: null };
    }
  }

  app.get(
    '/health',
    {
      schema: {
        tags: ['system'],
        summary: 'Service health (no API key needed)',
        description: '`degraded` when neither a poll has succeeded within its longest planned gap (12.5 min by default) nor a new result arrived in the last 150 min; HTTP 503 when the database is down.',
        security: [],
        response: { 200: healthSchema, 503: healthSchema },
      },
    },
    async (request, reply) => {
      const { db, jobs, lastResultAt } = await cache.wrap('health-probe', PROBE_TTL_MS, probe);
      const fresh = freshness({ lastPollAt: jobs['poll-latest']?.lastSuccessAt, lastResultAt, staleAfterSec: config.scraper.staleAfterSec, now: now() });
      const { lastPollAgeSec, lastResultAgeSec } = fresh;
      const status = db === 'down' ? 'down' : fresh.status;

      reply.code(db === 'down' ? 503 : 200).header('cache-control', 'no-store');
      return {
        ok: db === 'up',
        data: {
          status,
          db,
          lastPollAgeSec,
          lastResultAgeSec,
          jobs,
          version,
          uptimeSec: Math.round((now().getTime() - startedAt.getTime()) / 1000),
        },
      };
    },
  );
}
