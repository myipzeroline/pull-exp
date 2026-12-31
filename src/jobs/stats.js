/**
 * Job stats as stored and shown: lists (e.g. per-lottery errors with their messages and URLs) become counts,
 * so neither the public health check nor the console ever repeats an error message from inside the stats.
 */
export function compactStats(stats) {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return stats ?? null;
  return Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]));
}
