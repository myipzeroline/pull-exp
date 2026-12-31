import { createLotteriesRepo } from './lotteries-repo.js';
import { createDrawsRepo } from './draws-repo.js';
import { createApiKeysRepo } from './api-keys-repo.js';
import { createJobStatusRepo } from './job-status-repo.js';
import { createAuditRepo } from './audit-repo.js';
import { createLeasesRepo } from './leases-repo.js';
import { createTelegramPostsRepo } from './telegram-posts-repo.js';

/** All data access, bound to one executor (a pool, or a connection inside a transaction). */
export function createRepos(db) {
  return {
    lotteries: createLotteriesRepo(db),
    draws: createDrawsRepo(db),
    apiKeys: createApiKeysRepo(db),
    jobStatus: createJobStatusRepo(db),
    leases: createLeasesRepo(db),
    telegramPosts: createTelegramPostsRepo(db),
    audit: createAuditRepo(db),
    async ping() {
      await db.query('SELECT 1');
    },
  };
}
