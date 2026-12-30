/**
 * The source corrected a published result, or disagrees with one an admin locked: both go to the change log
 * (actor = system) and the server log, so the owner sees them in the console.
 */
export async function recordCorrections({ repos, log }, counts) {
  for (const c of counts.corrections ?? []) {
    log.warn({ slug: c.slug, drawDate: c.drawDate, from: c.from, to: c.to }, 'source corrected a result');
    await repos.audit?.record({ action: 'draw.corrected', target: `${c.slug} ${c.drawDate}`, details: { from: c.from, to: c.to } });
  }
  for (const c of counts.newConflicts ?? []) {
    log.warn({ slug: c.slug, drawDate: c.drawDate, locked: c.locked, source: c.source }, 'source disagrees with a locked result');
    await repos.audit?.record({ action: 'draw.conflict', target: `${c.slug} ${c.drawDate}`, details: { locked: c.locked, source: c.source } });
  }
}
