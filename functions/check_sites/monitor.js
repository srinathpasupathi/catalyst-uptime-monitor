'use strict';

const { randomUUID } = require('node:crypto');
const { buildEmail } = require('./email');

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_SITES = 100;
const PARALLEL_CHECKS = 10;
const CHECKING_MS = 4 * MINUTE; // no new check starts after this
// Longer than the 15 minutes a job function can run, so a run that is still
// going never loses its lease. A crashed run blocks others for this long.
const LEASE_MS = 16 * MINUTE;
const MIN_GAP_MS = 45_000; // a second run this close to the last one is a duplicate
const CLEANUP_BATCH = 100;
const CLEANUP_BATCHES = 10;

/** One scheduled run. `check` and `store` are passed in so tests can replace them. */
async function runChecks({ store, check, config, now = Date.now }) {
  const startedAt = now();
  const lockId = await store.claimRun(randomUUID(), startedAt, LEASE_MS);
  if (!lockId) {
    return { skipped: true, errors: [] };
  }
  const summary = { checked: 0, opened: 0, closed: 0, emailed: 0, deleted: 0, errors: [] };
  try {
    await checkAll({ store, check, config, now, startedAt, summary });
    // A mail or cleanup problem must not hide the results that were just saved.
    await attempt(summary, 'email', () => sendAlerts({ store, config, now, summary }));
    await attempt(summary, 'cleanup', () => cleanUp({ store, config, now, summary }));
  } finally {
    await attempt(summary, 'release', () => store.releaseRun(lockId, startedAt + MIN_GAP_MS));
  }
  return summary;
}

async function attempt(summary, step, action) {
  try {
    await action();
  } catch (error) {
    summary.errors.push(`${step}: ${error.message}`);
  }
}

async function checkAll({ store, check, config, now, startedAt, summary }) {
  const enabled = await store.enabledSites(MAX_SITES + 1);
  const sites = enabled.slice(0, MAX_SITES);
  const tooMany = enabled.length > MAX_SITES;
  if (tooMany) {
    summary.errors.push(`more than ${MAX_SITES} sites are enabled, the rest is not checked`);
  }

  const results = [];
  const queue = [...sites];
  const worker = async () => {
    while (queue.length && now() - startedAt < CHECKING_MS) {
      const site = queue.shift();
      const result = await check(site.url);
      results.push({ ...result, site, streak: nextStreak(site.streak, result.up), checkedAt: now() });
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_CHECKS }, worker));
  if (queue.length) summary.errors.push(`no time left for ${queue.length} sites`);
  summary.checked = results.length;

  if (results.length) {
    await store.saveResults(results);
    await store.saveStreaks(results);
  }

  // This looks at the length of the streak, not at the moment it changed. If a
  // run stops before this point, the next one still opens or closes the incident.
  const open = new Map((await store.openIncidents()).map((i) => [i.siteId, i]));
  for (const { site, streak, problem, status } of results) {
    const incident = open.get(site.id);
    if (!incident && streak <= -config.failuresBeforeAlert) {
      const cause = problem === 'http_status' ? `HTTP ${status}` : problem;
      await store.openIncident(site, cause, now());
      summary.opened++;
    } else if (incident && streak >= config.successesBeforeRecovery) {
      await store.closeIncident(incident.id, now(), true);
      summary.closed++;
    }
  }
  // A site that was switched off or deleted cannot recover. Close without an email.
  if (!tooMany) {
    const ids = new Set(sites.map((site) => site.id));
    for (const incident of open.values()) {
      if (!ids.has(incident.siteId)) await store.closeIncident(incident.id, now(), false);
    }
  }
}

// Positive: successes in a row. Negative: failures in a row.
function nextStreak(streak, up) {
  const next = up ? Math.max(streak, 0) + 1 : Math.min(streak, 0) - 1;
  return Math.max(-1_000_000, Math.min(1_000_000, next));
}

async function sendAlerts({ store, config, now, summary }) {
  const since = now() - DAY; // older news is not worth an email any more
  const opened = await store.unsentOpened(since);
  const closed = await store.unsentClosed(since);
  if (!opened.length && !closed.length) return;
  if (!config.from || !config.to.length) throw new Error('ALERT_FROM and ALERT_TO are not set');
  await store.sendEmail({ from: config.from, to: config.to, ...buildEmail(opened, closed) });
  summary.emailed = opened.length + closed.length;
  // Marked after sending: a crash in between repeats an email, but loses none.
  await store.markSent(opened, closed, now());
}

async function cleanUp({ store, config, now, summary }) {
  const before = now() - config.keepResultsDays * DAY;
  for (let batch = 0; batch < CLEANUP_BATCHES; batch++) {
    const deleted = await store.deleteResultsBefore(before, CLEANUP_BATCH);
    summary.deleted += deleted;
    if (deleted < CLEANUP_BATCH) return;
  }
}

module.exports = { runChecks, nextStreak, MAX_SITES, LEASE_MS };
